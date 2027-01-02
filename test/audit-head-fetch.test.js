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
    { id: 2, body: null, author_association: null, created_at: null, performed_via_github_app: null },
    { id: 3, body: 'c', author_association: 'OWNER', created_at: '2026-12-28T10:02:00Z' }
  ], [
    { id: 4, body: 'd', author_association: 'NONE', created_at: '2026-12-28T10:03:00Z' }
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
    assert.deepEqual(comments[1], { id: 2, body: '', authorAssociation: '', createdAt: '', app: '', lastEditedAt: '2026-12-28T11:00:00Z' });
    assert.equal(comments[0].authorAssociation, 'MEMBER');
    assert.equal(comments[0].createdAt, '2026-12-28T10:00:00Z');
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
  test('SHA i rodzice małymi literami; commit bez pola parents ma pustą listę', () => {
    const gh = fakeGh({ routes: { [`repos/${REPO}/pulls/7/commits?per_page=100`]: [[{ sha: 'ABC', parents: [{ sha: 'DEF' }, { sha: '012' }] }], [{ sha: 'X1' }]] } });
    assert.deepEqual(readCommits(REPO, 7, gh), [{ sha: 'abc', parents: ['def', '012'] }, { sha: 'x1', parents: [] }]);
    assert.deepEqual(gh.calls[0], ['api', '--paginate', '--slurp', `repos/${REPO}/pulls/7/commits?per_page=100`]);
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
  test('zachowuje tylko pola używane przez ocenę; brak listy plików to pusta lista', () => {
    assert.deepEqual(filesOf(many(1)).files[0], { filename: 'f0', status: 'modified', previous_filename: undefined, patch: '@@', sha: 's' });
    assert.deepEqual(filesOf({}), { files: [], complete: true });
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
