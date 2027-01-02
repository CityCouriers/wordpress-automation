'use strict';

/**
 * #345: odczyt stanu PR dla `audit-head` (scripts/quality/audit-head-fetch.js). Testy
 * podstawiają `gh`, więc nic nie wychodzi do sieci; sprawdzają kształt zapytań, łączenie
 * komentarzy REST z `lastEditedAt` z GraphQL (brak danych = edytowany) i granicę
 * niepełnej listy plików.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { fetchInput, makeApi, readComments, readCommits, filesOf, refPath, FILES_LIMIT } = require('../scripts/quality/audit-head-fetch.js');

const REPO = 'owner/name';

/** Atrapa `gh`: odpowiada wg klucza ścieżki REST albo kolejnymi stronami GraphQL; zapisuje wywołania. */
function fakeGh({ routes = {}, graphqlPages = [] } = {}) {
  const calls = [];
  let page = 0;
  const gh = args => {
    calls.push(args);
    if (args.includes('graphql')) return JSON.stringify(graphqlPages[page++]);
    const key = args.find(arg => arg.startsWith('repos/'));
    if (!(key in routes)) throw new Error('nieznana trasa ' + key);
    return JSON.stringify(routes[key]);
  };
  gh.calls = calls;
  return gh;
}

const gqlPage = (nodes, next) => ({
  data: { repository: { pullRequest: { comments: { pageInfo: { hasNextPage: Boolean(next), endCursor: next || null }, nodes } } } }
});

describe('readComments', () => {
  const rest = [[
    { id: 1, body: 'a', author_association: 'MEMBER', created_at: '2026-12-28T10:00:00Z', performed_via_github_app: { name: 'ChatGPT Codex Connector' } },
    { id: 2, body: 'b', author_association: 'NONE', created_at: '2026-12-28T10:01:00Z', performed_via_github_app: null },
    { id: 3, body: 'c', author_association: 'OWNER', created_at: '2026-12-28T10:02:00Z', performed_via_github_app: null }
  ], [
    { id: 4, body: 'd', author_association: 'NONE', created_at: '2026-12-28T10:03:00Z', performed_via_github_app: null }
  ]];

  test('łączy REST z GraphQL po id, stronicuje GraphQL kursorem i oznacza brak danych jako unknown', () => {
    const gh = fakeGh({
      routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: rest },
      graphqlPages: [gqlPage([{ databaseId: 1, lastEditedAt: null }, { databaseId: 2, lastEditedAt: '2026-12-28T11:00:00Z' }], 'CUR1'), gqlPage([{ databaseId: 3, lastEditedAt: null }])]
    });
    const comments = readComments(REPO, 7, gh);
    assert.deepEqual(comments.map(x => x.id), [1, 2, 3, 4]);
    assert.deepEqual(comments.map(x => x.lastEditedAt), ['', '2026-12-28T11:00:00Z', '', 'unknown']);
    assert.deepEqual(comments.map(x => x.app), ['ChatGPT Codex Connector', '', '', '']);
    assert.deepEqual(comments[1], { id: 2, body: 'b', authorAssociation: 'NONE', createdAt: '2026-12-28T10:01:00Z', app: '', lastEditedAt: '2026-12-28T11:00:00Z' });
    assert.equal(comments[0].authorAssociation, 'MEMBER');
    assert.equal(comments[0].createdAt, '2026-12-28T10:00:00Z');
  });

  test('znacznik edycji: tylko jawny null to brak edycji; brak pola, pusty napis i zły typ to nieznany (czerwone)', () => {
    const edits = nodes => readComments(REPO, 7, fakeGh({
      routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [rest[0].slice(0, 1)] },
      graphqlPages: [gqlPage(nodes)]
    }))[0].lastEditedAt;
    assert.equal(edits([{ databaseId: 1, lastEditedAt: null }]), '');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: '2026-12-28T11:00:00Z' }]), '2026-12-28T11:00:00Z');
    assert.equal(edits([{ databaseId: 1 }]), 'unknown');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: undefined }]), 'unknown');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: '' }]), 'unknown');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: 5 }]), 'unknown');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: false }]), 'unknown');
    assert.equal(edits([{ databaseId: 2, lastEditedAt: null }]), 'unknown');
    assert.equal(edits([{ lastEditedAt: null }]), 'unknown');
  });

  test('pola komentarza REST są wymagane: brak, null albo zły typ to błąd odczytu, nie wartość domyślna', () => {
    const base = rest[0][0];
    const read = comment => readComments(REPO, 7, fakeGh({
      routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [[comment]] },
      graphqlPages: [gqlPage([])]
    }));
    assert.equal(read(base).length, 1);
    const without = key => Object.fromEntries(Object.entries(base).filter(([k]) => k !== key));
    for (const [key, what] of [['id', 'comment\\.id'], ['body', 'comment\\.body'], ['author_association', 'comment\\.author_association'], ['created_at', 'comment\\.created_at'], ['performed_via_github_app', 'performed_via_github_app']]) {
      assert.throws(() => read(without(key)), new RegExp(what), 'brak ' + key);
    }
    for (const [key, bad] of [['id', '1'], ['body', null], ['author_association', null], ['created_at', null], ['performed_via_github_app', 'app'], ['performed_via_github_app', {}]]) {
      assert.throws(() => read({ ...base, [key]: bad }), /wymaganego pola/, key + '=' + JSON.stringify(bad));
    }
    assert.throws(() => read({ ...base, performed_via_github_app: {} }), /performed_via_github_app\.name/);
    // jawny null aplikacji (komentarz z gh albo przeglądarki) jest poprawny
    assert.equal(read({ ...base, performed_via_github_app: null })[0].app, '');
  });

  test('author_association: tylko znane wartości API (każda z osobna poprawna), inny napis albo pusty to błąd odczytu, nie „nieuprawniony”', () => {
    const base = rest[0][0];
    const read = association => readComments(REPO, 7, fakeGh({
      routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [[{ ...base, author_association: association }]] },
      graphqlPages: [gqlPage([])]
    }))[0].authorAssociation;
    for (const known of ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', 'NONE']) assert.equal(read(known), known);
    for (const bad of ['', 'ORG_ADMIN', 'member', ' MEMBER', null, 1]) assert.throws(() => read(bad), /comment\.author_association/, JSON.stringify(bad));
  });

  test('kolejność odczytu: najpierw REST (treść), potem GraphQL (edycja); edycja między odczytami nie daje starej treści z „nieedytowany”', () => {
    const gh = fakeGh({ routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [[]] }, graphqlPages: [gqlPage([])] });
    readComments(REPO, 7, gh);
    assert.deepEqual(gh.calls.map(args => args.includes('graphql')), [false, true]);
  });

  test('stronicowanie GraphQL: pageInfo, hasNextPage (wartość logiczna), endCursor przy następnej stronie i nodes są wymagane (bez zapętlenia na pierwszej stronie)', () => {
    const read = page => readComments(REPO, 7, fakeGh({ routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [[]] }, graphqlPages: [page, gqlPage([])] }));
    const page = info => ({ data: { repository: { pullRequest: { comments: { pageInfo: info, nodes: [] } } } } });
    assert.deepEqual(read(page({ hasNextPage: false })), []);
    assert.deepEqual(read(page({ hasNextPage: true, endCursor: 'C1' })), []);
    assert.throws(() => read(page({ hasNextPage: true, endCursor: null })), /pageInfo\.endCursor/);
    assert.throws(() => read(page({ hasNextPage: true, endCursor: '' })), /pageInfo\.endCursor/);
    assert.throws(() => read(page({ hasNextPage: true })), /pageInfo\.endCursor/);
    assert.throws(() => read(page({})), /pageInfo\.hasNextPage/);
    assert.throws(() => read(page({ hasNextPage: 'false' })), /pageInfo\.hasNextPage/);
    assert.throws(() => read(page({ hasNextPage: null })), /pageInfo\.hasNextPage/);
    assert.throws(() => read(page(undefined)), /pola pageInfo/);
    assert.throws(() => read({ data: { repository: { pullRequest: { comments: { pageInfo: { hasNextPage: false } } } } } }), /pola nodes/);
  });

  test('powtórzony databaseId w GraphQL (także dwa razy null) to nieznany znacznik edycji, nie ostatni wpis', () => {
    const edits = nodes => readComments(REPO, 7, fakeGh({
      routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [rest[0].slice(0, 1)] },
      graphqlPages: [gqlPage(nodes)]
    }))[0].lastEditedAt;
    assert.equal(edits([{ databaseId: 1, lastEditedAt: null }]), '');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: '2026-12-28T11:00:00Z' }, { databaseId: 1, lastEditedAt: null }]), 'unknown');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: null }, { databaseId: 1, lastEditedAt: null }]), 'unknown');
    assert.equal(edits([{ databaseId: 1, lastEditedAt: null }, { databaseId: 1, lastEditedAt: null }, { databaseId: 1, lastEditedAt: null }]), 'unknown');
  });

  test('zapytania GraphQL: numer PR jako liczba (-F), kursor jako napis (-f) dopiero od drugiej strony', () => {
    const gh = fakeGh({
      routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [[]] },
      graphqlPages: [gqlPage([], '12345'), gqlPage([])]
    });
    readComments(REPO, 7, gh);
    const [first, second] = gh.calls.filter(args => args.includes('graphql'));
    assert.deepEqual(first.slice(0, 3), ['api', 'graphql', '-f']);
    assert.equal(first.some(arg => arg.startsWith('cursor=')), false);
    assert.ok(first.includes('owner=owner') && first.includes('name=name') && first.includes('number=7'));
    assert.deepEqual(first.filter(arg => !arg.startsWith('query=')), ['api', 'graphql', '-f', '-F', 'owner=owner', '-F', 'name=name', '-F', 'number=7']);
    assert.equal(first.filter(arg => arg === '-F').length, 3);
    assert.equal(first.includes('cursor=12345'), false);
    assert.deepEqual(second.slice(-2), ['-f', 'cursor=12345']);
    assert.match(first.find(a => a.startsWith('query=')), /pullRequest\(number:\$number\)[\s\S]*lastEditedAt/);
  });

  test('REST stronicowany do końca (--paginate --slurp, 100 na stronę)', () => {
    const gh = fakeGh({ routes: { [`repos/${REPO}/issues/7/comments?per_page=100`]: [[]] }, graphqlPages: [gqlPage([])] });
    readComments(REPO, 7, gh);
    const restCall = gh.calls.find(args => !args.includes('graphql'));
    assert.deepEqual(restCall, ['api', '--paginate', '--slurp', `repos/${REPO}/issues/7/comments?per_page=100`]);
  });
});

describe('readCommits', () => {
  test('SHA i rodzice małymi literami; commit bez rodziców (pusta lista) jest poprawny', () => {
    const gh = fakeGh({ routes: { [`repos/${REPO}/pulls/7/commits?per_page=100`]: [[{ sha: 'ABC', parents: [{ sha: 'DEF' }, { sha: '012' }] }], [{ sha: 'X1', parents: [] }]] } });
    assert.deepEqual(readCommits(REPO, 7, gh), [{ sha: 'abc', parents: ['def', '012'] }, { sha: 'x1', parents: [] }]);
    assert.deepEqual(gh.calls[0], ['api', '--paginate', '--slurp', `repos/${REPO}/pulls/7/commits?per_page=100`]);
  });

  test('brak pola commitu (sha, parents, sha rodzica) albo zły typ to błąd odczytu, nie pusta lista rodziców', () => {
    const read = commit => readCommits(REPO, 7, fakeGh({ routes: { [`repos/${REPO}/pulls/7/commits?per_page=100`]: [[commit]] } }));
    assert.equal(read({ sha: 'a', parents: [{ sha: 'b' }] }).length, 1);
    assert.throws(() => read({ parents: [] }), /commit\.sha/);
    assert.throws(() => read({ sha: 5, parents: [] }), /commit\.sha/);
    assert.throws(() => read({ sha: 'a' }), /commit\.parents/);
    assert.throws(() => read({ sha: 'a', parents: null }), /commit\.parents/);
    assert.throws(() => read({ sha: 'a', parents: {} }), /commit\.parents/);
    assert.throws(() => read({ sha: 'a', parents: [{}] }), /commit\.parents\.sha/);
    assert.throws(() => read({ sha: 'a', parents: [null] }), /commit\.parents\.sha/);
  });
});

describe('filesOf i granica niepełnej listy', () => {
  const many = n => ({ files: Array.from({ length: n }, (_, i) => ({ filename: 'f' + i, status: 'modified', patch: '@@', sha: 's', extra: 'pomijane' })) });
  test('poniżej limitu kompletna, od limitu niepełna (odpowiedź mogła zostać obcięta)', () => {
    assert.equal(FILES_LIMIT, 300);
    assert.equal(filesOf(many(299)).complete, true);
    assert.equal(filesOf(many(300)).complete, false);
    assert.equal(filesOf(many(301)).complete, false);
  });
  test('zachowuje tylko pola używane przez ocenę; pusta lista plików jest kompletna', () => {
    assert.deepEqual(filesOf(many(1)).files[0], { filename: 'f0', status: 'modified', previous_filename: undefined, patch: '@@', sha: 's' });
    assert.deepEqual(filesOf({ files: [] }), { files: [], complete: true });
  });

  test('brak listy plików (brak pola, null, nie tablica) to błąd odczytu, nie kompletna pusta lista', () => {
    for (const response of [{}, { files: null }, { files: undefined }, { files: 'a' }, { files: {} }, null, undefined]) {
      assert.throws(() => filesOf(response), /pola files/, JSON.stringify(response));
    }
  });

  test('pusta nazwa pliku to błąd odczytu; przeniesiony albo skopiowany plik wymaga niepustej poprzedniej nazwy, inne statusy jej nie wymagają', () => {
    assert.throws(() => filesOf({ files: [{ filename: '', status: 'added' }] }), /file\.filename/);
    for (const status of ['renamed', 'copied']) {
      assert.equal(filesOf({ files: [{ filename: 'n', status, previous_filename: 'o' }] }).files[0].previous_filename, 'o');
      assert.throws(() => filesOf({ files: [{ filename: 'n', status }] }), /file\.previous_filename/, status);
      assert.throws(() => filesOf({ files: [{ filename: 'n', status, previous_filename: '' }] }), /file\.previous_filename/, status);
      assert.throws(() => filesOf({ files: [{ filename: 'n', status, previous_filename: null }] }), /file\.previous_filename/, status);
    }
    for (const status of ['added', 'modified', 'removed', 'changed']) assert.equal(filesOf({ files: [{ filename: 'n', status }] }).files[0].previous_filename, undefined);
  });

  test('pusta łatka to brak łatki (plik identyfikuje blob), niepusta zostaje, brak zostaje brakiem', () => {
    const patchOf = patch => filesOf({ files: [{ filename: 'a', status: 'modified', patch, sha: 'b' }] }).files[0].patch;
    assert.equal(patchOf(''), undefined);
    assert.equal(patchOf('@@\n+x'), '@@\n+x');
    assert.equal(patchOf(undefined), undefined);
    assert.equal(patchOf(null), null);
  });

  test('plik bez nazwy albo statusu to błąd odczytu; pola opcjonalne (łatka, blob, poprzednia nazwa) mogą nie występować', () => {
    assert.deepEqual(filesOf({ files: [{ filename: 'a', status: 'added' }] }).files, [{ filename: 'a', status: 'added', previous_filename: undefined, patch: undefined, sha: undefined }]);
    assert.throws(() => filesOf({ files: [{ status: 'added' }] }), /file\.filename/);
    assert.throws(() => filesOf({ files: [{ filename: 5, status: 'added' }] }), /file\.filename/);
    assert.throws(() => filesOf({ files: [{ filename: 'a' }] }), /file\.status/);
    assert.throws(() => filesOf({ files: [null] }), /file\.filename/);
  });
});

describe('refPath', () => {
  test('koduje segmenty, zostawia ukośniki', () => {
    assert.equal(refPath('main'), 'main');
    assert.equal(refPath('release/v 1#2'), 'release/v%201%232');
  });
});

describe('makeApi', () => {
  test('compare i commitFiles czytają odpowiednie trasy względem ustalonej bazy', () => {
    const gh = fakeGh({
      routes: {
        [`repos/${REPO}/compare/BASE...HEAD1`]: { files: [{ filename: 'a', status: 'added' }] },
        [`repos/${REPO}/commits/M1`]: { files: [] }
      }
    });
    const api = makeApi(REPO, 'BASE', gh);
    assert.deepEqual(api.compare('HEAD1'), { files: [{ filename: 'a', status: 'added', previous_filename: undefined, patch: undefined, sha: undefined }], complete: true });
    assert.deepEqual(api.commitFiles('M1'), { files: [], complete: true });
    assert.deepEqual(gh.calls, [['api', `repos/${REPO}/compare/BASE...HEAD1`], ['api', `repos/${REPO}/commits/M1`]]);
  });
});

describe('fetchInput', () => {
  test('składa wejście z PR, commitów i komentarzy; baza czytana jako SHA gałęzi bazowej', () => {
    const gh = fakeGh({
      routes: {
        [`repos/${REPO}/pulls/7`]: { head: { sha: 'ABCDEF' }, base: { ref: 'feature/base' }, body: null, commits: 2 },
        [`repos/${REPO}`]: { default_branch: 'feature/base' },
        [`repos/${REPO}/git/ref/heads/feature/base`]: { object: { sha: 'BASESHA' } },
        [`repos/${REPO}/pulls/7/commits?per_page=100`]: [[{ sha: 'abcdef', parents: [{ sha: '1' }] }]],
        [`repos/${REPO}/issues/7/comments?per_page=100`]: [[]],
        [`repos/${REPO}/compare/BASESHA...abcdef`]: { files: [] }
      },
      graphqlPages: [gqlPage([])]
    });
    const { input, api } = fetchInput(REPO, 7, gh);
    assert.deepEqual(input, { headSha: 'abcdef', baseRef: 'feature/base', defaultBranch: 'feature/base', prBody: '', commitCount: 2, commits: [{ sha: 'abcdef', parents: ['1'] }], comments: [] });
    assert.equal(api.compare('abcdef').complete, true);
    assert.deepEqual(gh.calls.filter(args => !args.includes('graphql')).slice(0, 3),
      [['api', `repos/${REPO}/pulls/7`], ['api', `repos/${REPO}/git/ref/heads/feature/base`], ['api', `repos/${REPO}`]]);
  });

  test('pola PR są wymagane: brak head.sha, base.ref, commits, default_branch, sha gałęzi bazowej albo pola body to błąd odczytu; null w body to pusta treść', () => {
    const good = () => ({
      [`repos/${REPO}/pulls/7`]: { head: { sha: 'ABCDEF' }, base: { ref: 'main' }, body: null, commits: 1 },
      [`repos/${REPO}`]: { default_branch: 'main' },
      [`repos/${REPO}/git/ref/heads/main`]: { object: { sha: 'BASESHA' } },
      [`repos/${REPO}/pulls/7/commits?per_page=100`]: [[{ sha: 'abcdef', parents: [] }]],
      [`repos/${REPO}/issues/7/comments?per_page=100`]: [[]]
    });
    const run = mutate => {
      const routes = good();
      mutate(routes);
      return fetchInput(REPO, 7, fakeGh({ routes, graphqlPages: [gqlPage([])] }));
    };
    const pullKey = `repos/${REPO}/pulls/7`;
    assert.equal(run(() => {}).input.prBody, '');
    assert.equal(run(routes => { routes[pullKey].body = 'Opis'; }).input.prBody, 'Opis');
    assert.throws(() => run(routes => { delete routes[pullKey].body; }), /pola body/);
    assert.throws(() => run(routes => { routes[pullKey].body = 5; }), /pola body/);
    assert.throws(() => run(routes => { delete routes[pullKey].head; }), /pola head/);
    assert.throws(() => run(routes => { delete routes[pullKey].head.sha; }), /head\.sha/);
    assert.throws(() => run(routes => { delete routes[pullKey].base; }), /pola base/);
    assert.throws(() => run(routes => { delete routes[pullKey].base.ref; }), /base\.ref/);
    assert.throws(() => run(routes => { delete routes[pullKey].commits; }), /pola commits/);
    assert.throws(() => run(routes => { routes[pullKey].commits = '1'; }), /pola commits/);
    assert.throws(() => run(routes => { delete routes[`repos/${REPO}`].default_branch; }), /default_branch/);
    assert.throws(() => run(routes => { routes[`repos/${REPO}`] = {}; }), /default_branch/);
    assert.throws(() => run(routes => { routes[`repos/${REPO}/git/ref/heads/main`] = {}; }), /pola object/);
    assert.throws(() => run(routes => { routes[`repos/${REPO}/git/ref/heads/main`] = { object: {} }; }), /object\.sha/);
  });

  test('błąd gh przerywa odczyt wyjątkiem (ocena zamienia go na czerwony wynik)', () => {
    assert.throws(() => fetchInput(REPO, 7, fakeGh()), /nieznana trasa/);
  });

  test('domyślny gh to wywołanie polecenia gh z ustawionym limitem wyniku', () => {
    const childProcess = require('child_process');
    const original = childProcess.execFileSync;
    const seen = [];
    childProcess.execFileSync = (command, args, options) => { seen.push({ command, options }); throw new Error('stop'); };
    try {
      assert.throws(() => fetchInput(REPO, 7), /stop/);
    } finally {
      childProcess.execFileSync = original;
    }
    assert.equal(seen[0].command, 'gh');
    assert.equal(seen[0].options.encoding, 'utf8');
    assert.equal(seen[0].options.maxBuffer, 32 * 1024 * 1024);
  });
});
