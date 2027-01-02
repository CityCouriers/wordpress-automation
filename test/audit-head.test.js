'use strict';

/**
 * #345: kontrola `audit-head` (scripts/quality/audit-head.js). Dane w kształcie API GitHuba,
 * a do każdego przypadku zielonego kontrola ujemna (ten sam układ z jedną zmianą daje
 * czerwone), żeby test umiał paść. Litery w nazwach przypadków odpowiadają AC-2 zgłoszenia.
 *
 * Układ bazowy: PR ma commity c1 <- c2 (c1 ma rodzica w bazie b0); werdykt dotyczy c2.
 * `merge(n)` to scalenie bazy (rodzice: poprzedni commit PR i commit bazy m<n>).
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, latestVerdict, baseMergeChain, patchBody, fileIdentity, verdictCommits, main, check } = require('../scripts/quality/audit-head.js');

const hex = (prefix, n) => (prefix + n.toString(16)).padEnd(40, prefix);
const s = sha => sha.slice(0, 7);
const c = n => hex('c', n); // commit PR
const m = n => hex('a', n); // commit bazy
const commit = (n, ...parents) => ({ sha: c(n), parents });
const GPT_APP = 'ChatGPT Codex Connector';
const SIG = '\n\n_— ChatGPT_';

let nextId = 1000;
function comment(body, overrides = {}) {
  const id = nextId++;
  return Object.assign({
    id,
    body,
    authorAssociation: 'MEMBER',
    createdAt: new Date(Date.UTC(2026, 11, 28, 10, 0, id % 60)).toISOString(),
    app: GPT_APP,
    lastEditedAt: ''
  }, overrides);
}
const ok = (sha, overrides) => comment(`/audit-ok\n\nAudyt PR, HEAD \`${sha}\`, bez uwag.${SIG}`, overrides);
const changes = (sha, overrides) => comment(`/audit-changes\n\nHEAD ${sha}, uwagi.${SIG}`, overrides);

const file = (filename, patch, extra = {}) => Object.assign({ filename, status: 'modified', patch, sha: 'blob-' + filename }, extra);
const PR_FILES = [file('scripts/x.js', '@@ -1,3 +1,4 @@ function a\n ctx\n+added\n ctx2'), file('docs/y.md', '@@ -10 +10 @@\n-old\n+new')];

/** Atrapa `api`: zwraca zadane listy plików i zapisuje wywołania; brak wpisu to wyjątek (jak błąd API). */
function fakeApi({ compare = {}, commitFiles = {} } = {}) {
  const calls = [];
  const wrap = (table, label) => sha => {
    calls.push(label + ':' + sha);
    if (!table[sha]) throw new Error('brak danych API dla ' + label + ' ' + sha);
    return table[sha];
  };
  return { compare: wrap(compare, 'compare'), commitFiles: wrap(commitFiles, 'commit'), calls };
}
const full = files => ({ files, complete: true });

function input(overrides = {}) {
  const commits = overrides.commits || [commit(1, m(0)), commit(2, c(1))];
  const headSha = overrides.headSha || commits[commits.length - 1].sha;
  return Object.assign({
    headSha,
    expectedHead: headSha,
    baseRef: 'main',
    defaultBranch: 'main',
    prBody: 'Opis PR.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    commitCount: commits.length,
    commits,
    comments: [ok(c(2))]
  }, overrides, { commits });
}

/** Układ „werdykt na c2, HEAD = scalenie bazy c3”. */
function mergedPr(overrides = {}) {
  const commits = [commit(1, m(0)), commit(2, c(1)), commit(3, c(2), m(1))];
  const api = fakeApi({
    compare: { [c(2)]: full(PR_FILES), [c(3)]: full(PR_FILES) },
    commitFiles: { [c(3)]: full([file('src/other.gs', '@@ -1 +1 @@\n-a\n+b')]) }
  });
  return { in: input(Object.assign({ commits }, overrides)), api };
}

describe('(a) werdykt na HEAD', () => {
  test('pełny SHA HEAD w werdykcie ChatGPT: zielone, bez odczytu diffów', () => {
    const api = fakeApi();
    const r = evaluate(input(), api);
    assert.equal(r.ok, true);
    assert.equal(r.verdict, c(2));
    assert.deepEqual(api.calls, []);
    assert.equal(r.summary, `✅ audit-head: /audit-ok (${s(c(2))}) obejmuje HEAD ${s(c(2))}.`);
  });
  test('kontrola ujemna: werdykt na starszym commicie bez kolejnych commitów (HEAD wyżej) jest czerwony', () => {
    const r = evaluate(input({ comments: [ok(c(1))] }), fakeApi());
    assert.equal(r.ok, false);
    assert.match(r.reason, new RegExp(`commit ${s(c(2))} po werdykcie nie jest scaleniem`));
  });
  test('wersja wielkimi literami SHA jest rozpoznana', () => {
    const r = evaluate(input({ comments: [ok(c(2).toUpperCase())] }), fakeApi());
    assert.equal(r.ok, true);
  });
});

describe('(b) i (c) scalenie bazy po werdykcie', () => {
  test('(b) scalenie bazy bez zmiany plików PR: zielone; łatka porównana bez nagłówków @@', () => {
    const { in: inp } = mergedPr();
    const headFiles = [file('scripts/x.js', '@@ -20,3 +20,4 @@ inna sekcja\n ctx\n+added\n ctx2'), PR_FILES[1]];
    // numer linii i sekcja w nagłówku różnią się, treść łatki nie
    const api2 = fakeApi({ compare: { [c(2)]: full(PR_FILES), [c(3)]: full(headFiles) }, commitFiles: { [c(3)]: full([file('src/other.gs', '@@')]) } });
    const r = evaluate(inp, api2);
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(api2.calls.sort(), ['commit:' + c(3), 'compare:' + c(2), 'compare:' + c(3)].sort());
    assert.equal(r.verdict, c(2));
  });
  test('(b) dwa scalenia bazy po werdykcie, oba czyste: zielone', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(3, c(2), m(1)), commit(4, c(3), m(2))];
    const api = fakeApi({
      compare: { [c(2)]: full(PR_FILES), [c(4)]: full(PR_FILES) },
      commitFiles: { [c(3)]: full([file('a.gs', '@@')]), [c(4)]: full([file('b.gs', '@@')]) }
    });
    assert.equal(evaluate(input({ commits }), api).ok, true);
  });
  test('(c) scalenie zmienia plik PR (nawet gdy łatka PR zostaje): czerwone', () => {
    const { in: inp } = mergedPr();
    const api = fakeApi({
      compare: { [c(2)]: full(PR_FILES), [c(3)]: full(PR_FILES) },
      commitFiles: { [c(3)]: full([file('scripts/x.js', '@@ -1 +1 @@\n-a\n+b')]) }
    });
    const r = evaluate(inp, api);
    assert.equal(r.ok, false);
    assert.equal(r.reason, `scalenie ${s(c(3))} zmienia pliki PR: scripts/x.js`);
  });
  test('(c) scalenie zmienia plik PR przez poprzednią nazwę (zmiana nazwy): czerwone', () => {
    const { in: inp } = mergedPr();
    const renamed = [file('new.js', '@@\n+x', { status: 'renamed', previous_filename: 'old.js' })];
    const api = fakeApi({
      compare: { [c(2)]: full(renamed), [c(3)]: full(renamed) },
      commitFiles: { [c(3)]: full([file('old.js', '@@')]) }
    });
    assert.match(evaluate(inp, api).reason, /zmienia pliki PR: old\.js/);
  });
  test('(c) zmieniony kontekst łatki po scaleniu (inny plik nietknięty przez scalenie): czerwone', () => {
    const { in: inp } = mergedPr();
    const headFiles = [file('scripts/x.js', '@@ -1,3 +1,4 @@ function a\n INNY\n+added\n ctx2'), PR_FILES[1]];
    const api = fakeApi({ compare: { [c(2)]: full(PR_FILES), [c(3)]: full(headFiles) }, commitFiles: { [c(3)]: full([]) } });
    const r = evaluate(inp, api);
    assert.equal(r.ok, false);
    assert.match(r.reason, /zmiany PR różnią się między werdyktem a HEAD: scripts\/x\.js$/);
  });
  test('(c) plik PR dodany albo usunięty po scaleniu: czerwone, z nazwami w kolejności alfabetycznej', () => {
    const { in: inp } = mergedPr();
    const headFiles = [PR_FILES[0], file('z-new.txt', '@@\n+n'), file('a-new.txt', '@@\n+n')];
    const api = fakeApi({ compare: { [c(2)]: full(PR_FILES), [c(3)]: full(headFiles) }, commitFiles: { [c(3)]: full([]) } });
    assert.match(evaluate(inp, api).reason, /: a-new\.txt, docs\/y\.md, z-new\.txt$/);
  });
  test('(c) ta sama łatka, inny status albo poprzednia nazwa: czerwone', () => {
    for (const patch of [{ status: 'added' }, { previous_filename: 'stara.js' }]) {
      const { in: inp } = mergedPr();
      const headFiles = [Object.assign({}, PR_FILES[0], patch), PR_FILES[1]];
      const api = fakeApi({ compare: { [c(2)]: full(PR_FILES), [c(3)]: full(headFiles) }, commitFiles: { [c(3)]: full([]) } });
      assert.equal(evaluate(inp, api).ok, false, JSON.stringify(patch));
    }
  });
  test('(c) plik bez łatki: porównanie po blobie; inny blob czerwony, ten sam zielony', () => {
    const bin = blob => file('img.png', undefined, { sha: blob });
    const run = (before, after) => {
      const { in: inp } = mergedPr();
      const api = fakeApi({ compare: { [c(2)]: full([bin(before)]), [c(3)]: full([bin(after)]) }, commitFiles: { [c(3)]: full([]) } });
      return evaluate(inp, api);
    };
    assert.equal(run('b1', 'b1').ok, true);
    assert.equal(run('b1', 'b2').ok, false);
  });
  test('(c) plik bez łatki i bez bloba nie ma tożsamości: czerwone', () => {
    const none = file('img.png', undefined, { sha: undefined });
    const { in: inp } = mergedPr();
    const api = fakeApi({ compare: { [c(2)]: full([none]), [c(3)]: full([none]) }, commitFiles: { [c(3)]: full([]) } });
    assert.match(evaluate(inp, api).reason, /plik bez łatki i bez bloba/);
  });
  test('(c) pusta łatka to łatka (plik z samą zmianą trybu ma sha, pusty napis nie jest brakiem)', () => {
    const empty = file('mode.sh', '', { sha: undefined });
    const { in: inp } = mergedPr();
    const api = fakeApi({ compare: { [c(2)]: full([empty]), [c(3)]: full([empty]) }, commitFiles: { [c(3)]: full([]) } });
    assert.equal(evaluate(inp, api).ok, true);
  });
});

describe('(d) commity po werdykcie, które nie są scaleniem bazy', () => {
  const okApi = () => fakeApi({ compare: { [c(2)]: full(PR_FILES), [c(3)]: full(PR_FILES), [c(4)]: full(PR_FILES) }, commitFiles: { [c(3)]: full([]), [c(4)]: full([]) } });
  test('zwykły commit po werdykcie: czerwone', () => {
    const r = evaluate(input({ commits: [commit(1, m(0)), commit(2, c(1)), commit(3, c(2))], comments: [ok(c(2))] }), okApi());
    assert.equal(r.ok, false);
    assert.equal(r.reason, `commit ${s(c(3))} po werdykcie nie jest scaleniem gałęzi bazowej`);
  });
  test('zwykły commit po scaleniu bazy: czerwone', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(3, c(2), m(1)), commit(4, c(3))];
    assert.equal(evaluate(input({ commits }), okApi()).ok, false);
  });
  test('scalenie dwóch commitów PR (oba rodzice w PR): czerwone', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(5, c(1)), commit(3, c(2), c(5))];
    const r = evaluate(input({ commits, comments: [ok(c(2))] }), okApi());
    assert.equal(r.ok, false);
    assert.match(r.reason, /nie jest scaleniem gałęzi bazowej/);
  });
  test('scalenie bazy, którego rodzicem w PR nie jest commit werdyktu (odgałęzienie): czerwone', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(3, c(1), m(1))];
    const r = evaluate(input({ commits, comments: [ok(c(2))] }), okApi());
    assert.equal(r.ok, false);
    assert.match(r.reason, /HEAD|commity PR nie wynikają|nie jest scaleniem/);
  });
  test('commit PR poza łańcuchem HEAD (lista niespójna, HEAD przesunięty): czerwone', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(9, c(1))];
    const inp = input({ commits, headSha: c(2), comments: [ok(c(1))] });
    assert.match(evaluate(inp, okApi()).reason, /commity PR nie wynikają z HEAD/);
  });
  test('HEAD starszy niż commit werdyktu (cofnięty HEAD): czerwone', () => {
    const commits = [commit(1, m(0)), commit(2, c(1))];
    const inp = input({ commits, headSha: c(2), comments: [ok(c(1))] });
    assert.equal(evaluate(inp, okApi()).ok, false);
    // HEAD starszy niż commit werdyktu: commity PR nie wynikają z takiego HEAD
    assert.match(baseMergeChain(commits, c(2), c(1)).reason, /commity PR nie wynikają z HEAD/);
  });
  test('po werdykcie są commity poza łańcuchem scaleń (dwa scalenia z jednego commitu)', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(3, c(2), m(1)), commit(4, c(2), m(2)), commit(5, c(3), c(4))];
    const chain = baseMergeChain(commits, c(2), c(5));
    assert.ok(chain.reason);
  });
  test('commit werdyktu albo HEAD spoza listy commitów PR: czerwone', () => {
    assert.match(baseMergeChain([commit(1, m(0))], c(7), c(1)).reason, /nie należy do commitów PR/);
    assert.match(baseMergeChain([commit(1, m(0))], c(1), c(7)).reason, /nie należy do commitów PR/);
  });
  test('kontrola dodatnia łańcucha: dwa scalenia po werdykcie dają listę scaleń od HEAD', () => {
    const commits = [commit(1, m(0)), commit(2, c(1)), commit(3, c(2), m(1)), commit(4, c(3), m(2))];
    assert.deepEqual(baseMergeChain(commits, c(2), c(4)), { merges: [c(4), c(3)] });
  });
});

describe('(e) werdykt od niewłaściwej strony albo zmieniony', () => {
  const run = comments => evaluate(input({ comments }), fakeApi());
  test('kontrola dodatnia: nieedytowany werdykt ChatGPT przez aplikację, od członka', () => {
    assert.equal(run([ok(c(2))]).ok, true);
  });
  test('edytowany werdykt: czerwone; brak danych o edycji (unknown) też', () => {
    for (const lastEditedAt of ['2026-12-28T11:00:00Z', 'unknown']) {
      const r = run([ok(c(2), { lastEditedAt })]);
      assert.equal(r.ok, false, lastEditedAt);
      assert.match(r.reason, /edytowany albo nie ma danych o edycji/);
    }
  });
  test('bez podpisu: czerwone', () => {
    assert.match(run([comment(`/audit-ok\n\nHEAD ${c(2)}`)]).reason, /brak werdyktu/);
  });
  test('podpis ChatGPT wysłany przez gh (aplikacja niezgodna): czerwone', () => {
    assert.match(run([ok(c(2), { app: '' })]).reason, /brak werdyktu/);
  });
  test('werdykt strony autora (Claude Code przez gh): nie jest werdyktem GPT', () => {
    const own = comment(`/audit-ok\n\nHEAD ${c(2)}\n\n_— Claude Code (agent lokalny)_`, { app: '' });
    assert.match(run([own]).reason, /brak werdyktu/);
  });
  test('autor komentarza spoza uprawnionych (NONE, CONTRIBUTOR): czerwone', () => {
    for (const authorAssociation of ['NONE', 'CONTRIBUTOR', 'FIRST_TIMER', '']) {
      assert.equal(run([ok(c(2), { authorAssociation })]).ok, false, authorAssociation);
    }
    for (const authorAssociation of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
      assert.equal(run([ok(c(2), { authorAssociation })]).ok, true, authorAssociation);
    }
  });
  test('treść PR podpisana przez ChatGPT: autor nie audytuje własnej zmiany, czerwone', () => {
    const r = evaluate(input({ prBody: 'Opis.' + SIG }), fakeApi());
    assert.equal(r.ok, false);
    assert.match(r.reason, /treść PR podpisana przez ChatGPT/);
  });
  test('komenda wcięta jak blok kodu albo z dopiskiem do nazwy nie jest werdyktem', () => {
    assert.equal(run([comment(`    /audit-ok\n\nHEAD ${c(2)}${SIG}`)]).ok, false);
    assert.equal(run([comment(`/audit-ok-nie\n\nHEAD ${c(2)}${SIG}`)]).ok, false);
  });
});

describe('(f) SHA w werdykcie', () => {
  const run = body => evaluate(input({ comments: [comment(body + SIG)] }), fakeApi());
  test('kontrola dodatnia: SHA w środku zdania, w apostrofach i w adresie', () => {
    assert.equal(run(`/audit-ok\n\nHEAD ${c(2)}.`).ok, true);
    assert.equal(run(`/audit-ok\n\nhttps://github.com/o/r/commit/${c(2)}`).ok, true);
  });
  test('skrócony SHA: czerwone', () => {
    const r = run(`/audit-ok\n\nHEAD ${c(2).slice(0, 7)}`);
    assert.equal(r.ok, false);
    assert.match(r.reason, /znaleziono 0/);
  });
  test('SHA w dłuższym ciągu (41 cyfr szesnastkowych, 64, z literą przed i po): czerwone', () => {
    for (const text of [c(2) + '0', '0' + c(2), c(2) + c(2), 'x' + c(2), c(2) + 'z', c(2) + '_', '_' + c(2)]) {
      assert.equal(run(`/audit-ok\n\nHEAD ${text}`).ok, false, text);
    }
  });
  test('SHA spoza commitów PR (commit bazy, blob): czerwone', () => {
    assert.equal(run(`/audit-ok\n\nHEAD ${m(5)}`).ok, false);
  });
  test('dwa różne commity PR w werdykcie: czerwone (niejednoznaczne); ten sam dwa razy: zielone', () => {
    const two = run(`/audit-ok\n\nHEAD ${c(2)}, poprzednio ${c(1)}`);
    assert.equal(two.ok, false);
    assert.match(two.reason, /znaleziono 2/);
    assert.equal(run(`/audit-ok\n\nHEAD ${c(2)} (${c(2)})`).ok, true);
  });
  test('SHA bazy obok SHA HEAD (jak w prawdziwych werdyktach „HEAD x, base y”): zielone', () => {
    assert.equal(run(`/audit-ok\n\nHEAD ${c(2)}, base ${m(1)}`).ok, true);
  });
  test('verdictCommits: zwraca tylko commity PR, w kolejności listy', () => {
    const commits = [commit(1, m(0)), commit(2, c(1))];
    assert.deepEqual(verdictCommits(`${c(2)} ${c(1)} ${m(3)}`, commits), [c(1), c(2)]);
    assert.deepEqual(verdictCommits(undefined, commits), []);
  });
});

describe('(g) późniejszy /audit-changes', () => {
  const at = (n, extra = {}) => Object.assign({ createdAt: `2026-12-28T10:00:${String(n).padStart(2, '0')}Z` }, extra);
  test('/audit-changes po /audit-ok: czerwone; kontrola ujemna: /audit-ok po /audit-changes zielone', () => {
    const afterChanges = evaluate(input({ comments: [ok(c(2), at(1)), changes(c(2), at(2))] }), fakeApi());
    assert.equal(afterChanges.ok, false);
    assert.match(afterChanges.reason, /najnowszy werdykt to \/audit-changes/);
    assert.equal(evaluate(input({ comments: [changes(c(2), at(1)), ok(c(2), at(2))] }), fakeApi()).ok, true);
  });
  test('kolejność wynika z daty utworzenia, nie z kolejności na liście', () => {
    assert.equal(evaluate(input({ comments: [ok(c(2), at(2)), changes(c(2), at(1))] }), fakeApi()).ok, true);
    assert.equal(evaluate(input({ comments: [changes(c(2), at(2)), ok(c(2), at(1))] }), fakeApi()).ok, false);
  });
  test('edytowany późniejszy /audit-changes nie jest pomijany: czerwone', () => {
    const r = evaluate(input({ comments: [ok(c(2), at(1)), changes(c(2), at(2, { lastEditedAt: '2026-12-28T12:00:00Z' }))] }), fakeApi());
    assert.equal(r.ok, false);
    assert.match(r.reason, /edytowany/);
  });
  test('/audit-changes od osoby spoza uprawnionych nie unieważnia werdyktu (kontrola ujemna do następnych)', () => {
    const stranger = changes(c(2), at(2, { authorAssociation: 'NONE' }));
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), stranger] }), fakeApi()).ok, true);
    const contributor = comment('Proszę o /audit-changes', at(2, { authorAssociation: 'CONTRIBUTOR', app: '' }));
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), contributor] }), fakeApi()).ok, true);
  });
  test('późniejszy /audit-changes od uprawnionego bez podpisu ChatGPT albo w niekanonicznej formie czerwieni (nie da się go pominąć)', () => {
    const forms = [
      comment(`/audit-changes\n\nHEAD ${c(2)}`, at(2, { app: '' })),
      comment(`/audit-changes\nnie`, at(2, { app: '', authorAssociation: 'OWNER' })),
      comment(`Po namyśle:\n/audit-changes${SIG}`, at(2)),
      comment(`> /audit-changes\n\ncytat${SIG}`, at(2)),
      comment('**/AUDIT-CHANGES**', at(2, { app: '', authorAssociation: 'COLLABORATOR' }))
    ];
    for (const form of forms) {
      const r = evaluate(input({ comments: [ok(c(2), at(1)), form] }), fakeApi());
      assert.equal(r.ok, false, form.body);
      assert.match(r.reason, /mógł go cofnąć/);
    }
  });
  test('późniejszy komentarz ChatGPT edytowany tak, że nie jest już komendą: czerwone; nieedytowany: zielone', () => {
    const later = (extra) => comment(`Poprawione, bez uwag.${SIG}`, at(2, extra));
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), later({})] }), fakeApi()).ok, true);
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), later({ lastEditedAt: '2026-12-28T12:00:00Z' })] }), fakeApi()).ok, false);
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), later({ lastEditedAt: 'unknown', app: '' })] }), fakeApi()).ok, false);
    const byApp = comment('treść bez podpisu', at(2, { lastEditedAt: '2026-12-28T12:00:00Z' }));
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), byApp] }), fakeApi()).ok, false);
  });
  test('edytowany komentarz ChatGPT starszy od werdyktu i edytowany komentarz człowieka po werdykcie nie czerwienią', () => {
    const older = comment(`Stara uwaga.${SIG}`, at(0, { lastEditedAt: '2026-12-28T12:00:00Z' }));
    assert.equal(evaluate(input({ comments: [older, ok(c(2), at(1))] }), fakeApi()).ok, true);
    const human = comment('Dopisek właściciela', at(2, { app: '', lastEditedAt: '2026-12-28T12:00:00Z' }));
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), human] }), fakeApi()).ok, true);
  });
  test('brak albo niepoprawna data utworzenia komentarza z komendą: czerwone; brak daty wzmianki po werdykcie też', () => {
    for (const createdAt of ['', 'wczoraj', undefined]) {
      const r = evaluate(input({ comments: [ok(c(2), at(1)), changes(c(2), { createdAt })] }), fakeApi());
      assert.equal(r.ok, false, String(createdAt));
      assert.match(r.reason, /bez poprawnej daty utworzenia/);
    }
    const mention = comment('/audit-changes', { createdAt: '', app: '' });
    assert.match(evaluate(input({ comments: [ok(c(2), at(1)), mention] }), fakeApi()).reason, /mógł go cofnąć/);
  });
  test('remis czasu: wynik nie zależy od kolejności na liście (wszystkie permutacje)', () => {
    const permutations = list => list.length < 2 ? [list] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [x, ...rest]));
    const a = ok(c(2), at(1, { id: 1 }));
    const b = changes(c(2), at(1, { id: 2 }));
    const d = ok(c(2), at(1, { id: 3 }));
    const e = changes(c(2), at(1, { id: 4 }));
    for (const list of permutations([a, b, d])) assert.equal(evaluate(input({ comments: list }), fakeApi()).ok, true, list.map(x => x.id).join());
    for (const list of permutations([a, b, d, e])) assert.equal(evaluate(input({ comments: list }), fakeApi()).ok, false, list.map(x => x.id).join());
    for (const list of permutations([b, d])) assert.equal(evaluate(input({ comments: list }), fakeApi()).ok, true);
  });
  test('wzmianka o /audit-changes z tym samym czasem co werdykt: o kolejności decyduje identyfikator', () => {
    const verdict = ok(c(2), at(1, { id: 10 }));
    const later = comment('/audit-changes', at(1, { id: 11, app: '' }));
    const earlier = comment('/audit-changes', at(1, { id: 9, app: '' }));
    assert.equal(evaluate(input({ comments: [verdict, later] }), fakeApi()).ok, false);
    assert.equal(evaluate(input({ comments: [later, verdict] }), fakeApi()).ok, false);
    assert.equal(evaluate(input({ comments: [verdict, earlier] }), fakeApi()).ok, true);
    assert.equal(evaluate(input({ comments: [earlier, verdict] }), fakeApi()).ok, true);
  });
  test('ten sam identyfikator i czas: rozstrzyga kolejność na liście (sortowanie stabilne)', () => {
    const first = ok(c(2), at(1, { id: 7 }));
    const second = changes(c(2), at(1, { id: 7 }));
    assert.equal(evaluate(input({ comments: [first, second] }), fakeApi()).ok, false);
    assert.equal(evaluate(input({ comments: [second, first] }), fakeApi()).ok, true);
  });
  test('sam werdykt wspominający /audit-changes w treści (np. „bez uwag do /audit-changes”) nie cofa siebie', () => {
    const verdict = comment(`/audit-ok\n\nHEAD ${c(2)}, brak powodu do /audit-changes.${SIG}`, at(1));
    assert.equal(evaluate(input({ comments: [verdict] }), fakeApi()).ok, true);
  });
  test('remis czasu rozstrzyga identyfikator komentarza, nie kolejność na liście', () => {
    const okFirst = ok(c(2), at(1, { id: 1 }));
    const changesSecond = changes(c(2), at(1, { id: 2 }));
    assert.equal(evaluate(input({ comments: [changesSecond, okFirst] }), fakeApi()).ok, false);
    const changesFirst = changes(c(2), at(1, { id: 3 }));
    const okSecond = ok(c(2), at(1, { id: 4 }));
    assert.equal(evaluate(input({ comments: [okSecond, changesFirst] }), fakeApi()).ok, true);
  });
  test('zwykły komentarz po werdykcie nie zmienia wyniku', () => {
    assert.equal(evaluate(input({ comments: [ok(c(2), at(1)), comment('Dzięki!' + SIG, at(2))] }), fakeApi()).ok, true);
  });
  test('latestVerdict: brak komentarzy; brak listy komentarzy to wyjątek (check() zamienia go na czerwony wynik)', () => {
    assert.match(latestVerdict([]).reason, /brak werdyktu/);
    assert.throws(() => latestVerdict(undefined), TypeError);
  });
  test('wynik czerwony bez werdyktu ma pusty `verdict`', () => {
    assert.equal(evaluate(input({ comments: [] }), fakeApi()).verdict, '');
  });
});

describe('baza PR i znaki sterujące w powodach', () => {
  test('PR skierowany do innej gałęzi niż domyślna albo bez danych o bazie: czerwone także przy werdykcie na HEAD', () => {
    assert.equal(evaluate(input(), fakeApi()).ok, true);
    const r = evaluate(input({ baseRef: 'release', defaultBranch: 'main' }), fakeApi());
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'PR nie jest skierowany do gałęzi domyślnej (release, domyślna: main)');
    assert.equal(evaluate(input({ baseRef: undefined, defaultBranch: undefined }), fakeApi()).reason, 'PR nie jest skierowany do gałęzi domyślnej (brak danych, domyślna: brak danych)');
    assert.equal(evaluate(input({ baseRef: 'main', defaultBranch: undefined }), fakeApi()).reason, 'PR nie jest skierowany do gałęzi domyślnej (main, domyślna: brak danych)');
  });
  test('nazwa pliku z PR ze znakami nowej linii nie tworzy osobnej linii w powodzie ani w podsumowaniu', () => {
    const { in: inp } = mergedPr();
    const evil = [file('x\n::add-mask::tajne\r\u2028::error::y', '@@\n+a')];
    const api = fakeApi({ compare: { [c(2)]: full(evil), [c(3)]: full(evil) }, commitFiles: { [c(3)]: full(evil) } });
    const r = evaluate(inp, api);
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.reason, /[\r\n\u2028\u2029]/);
    assert.doesNotMatch(r.summary, /[\r\n\u2028\u2029]/);
    assert.ok(r.reason.includes('x ::add-mask::tajne ::error::y'));
  });
});

describe('(h) niepełne dane i błędy API', () => {
  test('HEAD z API inny niż w zdarzeniu: czerwone', () => {
    const r = evaluate(input({ expectedHead: c(1) }), fakeApi());
    assert.equal(r.ok, false);
    assert.equal(r.reason, `HEAD PR (${s(c(2))}) inny niż w zdarzeniu (${s(c(1))})`);
  });
  test('brak HEAD w danych: czerwone', () => {
    assert.equal(evaluate(input({ headSha: '', expectedHead: '' }), fakeApi()).ok, false);
  });
  test('lista commitów niekompletna (licznik PR większy) albo pusta: czerwone', () => {
    assert.match(evaluate(input({ commitCount: 251 }), fakeApi()).reason, /lista commitów PR niekompletna/);
    assert.equal(evaluate(input({ commits: [], headSha: c(2), commitCount: 0 }), fakeApi()).ok, false);
  });
  test('compare niepełne (limit plików): czerwone', () => {
    const { in: inp } = mergedPr();
    for (const [verdictSide, headSide] of [[false, true], [true, false]]) {
      const api = fakeApi({
        compare: { [c(2)]: { files: PR_FILES, complete: verdictSide }, [c(3)]: { files: PR_FILES, complete: headSide } },
        commitFiles: { [c(3)]: full([]) }
      });
      assert.match(evaluate(inp, api).reason, /lista plików z API niepełna/);
    }
  });
  test('pliki scalenia niepełne: czerwone', () => {
    const { in: inp } = mergedPr();
    const api = fakeApi({ compare: { [c(2)]: full(PR_FILES), [c(3)]: full(PR_FILES) }, commitFiles: { [c(3)]: { files: [], complete: false } } });
    assert.equal(evaluate(inp, api).reason, `lista plików scalenia ${s(c(3))} niepełna`);
  });
  test('błąd API w trakcie oceny: wyjątek, który check() zamienia na czerwony wynik', () => {
    const { in: inp } = mergedPr();
    assert.throws(() => evaluate(inp, fakeApi()), /brak danych API/);
  });
});

describe('(i) przeliczenie po edycji albo usunięciu werdyktu na tym samym HEAD', () => {
  const comments = [ok(c(2), { createdAt: '2026-12-28T10:00:01Z' })];
  test('ten sam stan PR: zielone, po edycji werdyktu czerwone, po usunięciu czerwone', () => {
    assert.equal(evaluate(input({ comments }), fakeApi()).ok, true);
    const edited = comments.map(x => Object.assign({}, x, { lastEditedAt: '2026-12-28T10:30:00Z' }));
    assert.equal(evaluate(input({ comments: edited }), fakeApi()).ok, false);
    assert.equal(evaluate(input({ comments: [] }), fakeApi()).ok, false);
  });
  test('usunięcie ostatniego ważnego werdyktu przy starszym ważnym: zielone tylko gdy starszy obejmuje HEAD', () => {
    const older = ok(c(2), { createdAt: '2026-12-28T09:00:00Z' });
    const newer = ok(c(2), { createdAt: '2026-12-28T10:00:00Z' });
    assert.equal(evaluate(input({ comments: [older, newer] }), fakeApi()).ok, true);
    assert.equal(evaluate(input({ comments: [older] }), fakeApi()).ok, true);
    const oldOnPrevious = ok(c(1), { createdAt: '2026-12-28T09:00:00Z' });
    assert.equal(evaluate(input({ comments: [oldOnPrevious] }), fakeApi()).ok, false);
  });
});

describe('funkcje pomocnicze', () => {
  test('patchBody usuwa tylko nagłówki hunków, nie linie zaczynające się od @@ w treści zmiany', () => {
    assert.equal(patchBody('@@ -1 +1 @@ f\n-a\n+b\n@@ -9 +9 @@\n ctx'), '-a\n+b\n ctx');
    assert.equal(patchBody('-@@ x\n+@@ y'), '-@@ x\n+@@ y');
    assert.equal(patchBody(undefined), 'undefined');
  });
  test('fileIdentity: dokładny kształt dla łatki, bloba, bloba bez sha i zmiany nazwy', () => {
    assert.equal(fileIdentity({ filename: 'f', status: 'modified', patch: '@@ h\n+x', sha: 's' }), JSON.stringify(['f', 'modified', '', 'patch:+x']));
    assert.equal(fileIdentity({ filename: 'f', status: 'added', sha: 's' }), JSON.stringify(['f', 'added', '', 'blob:s']));
    assert.equal(fileIdentity({ filename: 'f', status: 'added' }), JSON.stringify(['f', 'added', '', 'blob:']));
    assert.equal(fileIdentity({ filename: 'n', status: 'renamed', previous_filename: 'o', patch: '' }), JSON.stringify(['n', 'renamed', 'o', 'patch:']));
  });
  test('verdictCommits: brak SHA w treści daje pustą listę, SHA w innej wielkości liter jest jeden raz', () => {
    const commits = [commit(1, m(0))];
    assert.deepEqual(verdictCommits('bez sha', commits), []);
    assert.deepEqual(verdictCommits(`${c(1)} ${c(1).toUpperCase()}`, commits), [c(1)]);
  });
  test('fileIdentity odróżnia łatkę od blobu o tej samej treści tekstowej', () => {
    const a = fileIdentity({ filename: 'f', status: 'modified', patch: 'x', sha: 's' });
    const b = fileIdentity({ filename: 'f', status: 'modified', sha: 'patch:x' });
    assert.notEqual(a, b);
  });
});

describe('check() i CLI: błędy odczytu są czerwone', () => {
  const REPO = 'o/r';
  const SHAS = { head: c(2) };
  const ENV = { EXPECTED_HEAD: SHAS.head };
  /** Atrapa `gh` zwracająca dane w kształcie API dla układu bazowego. */
  function gh(overrides = {}) {
    const verdictBody = `/audit-ok\n\nHEAD ${SHAS.head}${SIG}`;
    const routes = Object.assign({
      'repos/o/r': { default_branch: 'main' },
      'repos/o/r/pulls/7': { head: { sha: SHAS.head.toUpperCase() }, base: { ref: 'main' }, body: 'Opis', commits: 2 },
      'repos/o/r/git/ref/heads/main': { object: { sha: m(1) } },
      'repos/o/r/pulls/7/commits?per_page=100': [[{ sha: c(1), parents: [{ sha: m(0) }] }, { sha: c(2), parents: [{ sha: c(1) }] }]],
      'repos/o/r/issues/7/comments?per_page=100': [[{ id: 1, body: verdictBody, author_association: 'MEMBER', created_at: '2026-12-28T10:00:00Z', performed_via_github_app: { name: GPT_APP } }]]
    }, overrides);
    return args => {
      const key = args.find(a => a.startsWith('repos/'));
      if (args.includes('graphql')) return JSON.stringify({ data: { repository: { pullRequest: { comments: { pageInfo: { hasNextPage: false }, nodes: [{ databaseId: 1, lastEditedAt: null }] } } } } });
      if (!(key in routes)) throw new Error('nieznana trasa ' + key + '\nszczegóły');
      if (routes[key] instanceof Error) throw routes[key];
      return JSON.stringify(routes[key]);
    };
  }
  test('zielony przebieg na danych w kształcie API; EXPECTED_HEAD wielkimi literami jest normalizowany', () => {
    const r = check(REPO, '7', { EXPECTED_HEAD: SHAS.head.toUpperCase() }, gh());
    assert.equal(r.ok, true, r.reason);
  });
  test('bez EXPECTED_HEAD (albo pusty, skrócony, nieszesnastkowy): czerwone', () => {
    const r = check(REPO, '7', {}, gh());
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'brak albo niepoprawny EXPECTED_HEAD (wymagany pełny SHA HEAD ze zdarzenia)');
    for (const bad of ['', c(2).slice(0, 7), c(2) + 'a', 'a' + c(2), ' ' + c(2), c(2) + '\n', 'z'.repeat(40)]) {
      const red = check(REPO, '7', { EXPECTED_HEAD: bad }, gh());
      assert.equal(red.ok, false, JSON.stringify(bad));
      assert.equal(red.reason, 'brak albo niepoprawny EXPECTED_HEAD (wymagany pełny SHA HEAD ze zdarzenia)', JSON.stringify(bad));
    }
    assert.equal(check(REPO, '7', ENV, gh()).ok, true);
  });
  test('EXPECTED_HEAD inny niż HEAD: czerwone', () => {
    assert.equal(check(REPO, '7', { EXPECTED_HEAD: c(1) }, gh()).ok, false);
  });
  test('błąd gh: czerwone z pierwszą linią komunikatu, bez wyjątku', () => {
    const r = check(REPO, '7', ENV, gh({ 'repos/o/r/pulls/7': new Error('HTTP 502\nszczegóły') }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'błąd odczytu stanu PR: HTTP 502');
    assert.equal(r.summary, '❌ audit-head: błąd odczytu stanu PR: HTTP 502.');
  });
  test('błąd bez komunikatu (wyjątek spoza Error): czerwone', () => {
    const r = check(REPO, '7', ENV, () => { throw undefined; });
    assert.equal(r.ok, false);
    assert.match(r.reason, /błąd odczytu stanu PR/);
  });
  test('main: kody wyjścia 0, 1, 2 i zapis podsumowania', () => {
    const out = [];
    const err = [];
    const log = console.log;
    const error = console.error;
    console.log = line => out.push(line);
    console.error = line => err.push(line);
    try {
      assert.equal(main(['--pr', '7', '--repo', REPO], ENV, gh()), 0);
      assert.equal(main(['--pr', '7', '--repo', REPO], { EXPECTED_HEAD: c(1) }, gh()), 1);
      assert.equal(main(['--pr', '7'], { ...ENV, GITHUB_REPOSITORY: REPO }, gh()), 0);
      assert.equal(main([], { ...ENV, GITHUB_REPOSITORY: REPO }, gh()), 2);
      assert.equal(main(['--pr', '7; rm', '--repo', REPO], ENV, gh()), 2);
      assert.equal(main(['--pr', '7'], ENV, gh()), 2);
      assert.equal(main(['--pr', '7', '--repo', 'a b/c'], ENV, gh()), 2);
    } finally {
      console.log = log;
      console.error = error;
    }
    assert.match(out[0], /^✅ audit-head/);
    assert.match(out[1], /^❌ audit-head/);
    assert.ok(err.some(line => /^::error::audit-head czerwone/.test(line)));
    assert.ok(err.some(line => /Usage: EXPECTED_HEAD=/.test(line)));
  });
  test('main: argumenty --pr i --repo walidowane dokładnie (cała wartość, oba człony repo)', () => {
    const failing = () => { throw new Error('gh niedostępne'); };
    const err = console.error;
    const log = console.log;
    console.error = () => {};
    console.log = () => {};
    try {
      // poprawne argumenty dochodzą do odczytu (czerwone = 1), niepoprawne kończą się kodem 2
      for (const args of [['--pr', '12', '--repo', 'ab/cd'], ['--pr', '7', '--repo', 'o.p-q_r/s.t-u_v']]) assert.equal(main(args, ENV, failing), 1, args.join(' '));
      for (const args of [['--pr', 'x7', '--repo', 'o/r'], ['--pr', '7x', '--repo', 'o/r'], ['--pr', '7', '--repo', 'o/r x'], ['--pr', '7', '--repo', 'o x/r'], ['--pr', '7', '--repo', 'o/'], ['--pr', '7', '--repo', '/r'], ['--pr', '7', '--repo', 'o']]) {
        assert.equal(main(args, ENV, failing), 2, args.join(' '));
      }
      // wartość flagi to następny argument; --repo nie jest brany za wartość cudzej flagi
      assert.equal(main(['x', '--pr', '7', 'y', '--repo', 'o/r'], ENV, failing), 1);
      assert.equal(main(['--pr', '7'], { ...ENV, GITHUB_REPOSITORY: 'o/r' }, failing), 1);
      assert.equal(main(['--repo', 'o/r'], ENV, failing), 2);
    } finally {
      console.error = err;
      console.log = log;
    }
  });
  test('main: ::error:: tylko przy czerwonym wyniku, użycie przy błędnych argumentach', () => {
    const out = [];
    const err = console.error;
    const log = console.log;
    console.error = line => out.push(line);
    console.log = () => {};
    try {
      main(['--pr', '7', '--repo', REPO], ENV, gh());
      assert.deepEqual(out, []);
      main(['--pr', '7', '--repo', REPO], { EXPECTED_HEAD: c(1) }, gh());
      assert.deepEqual(out, ['::error::audit-head czerwone; zob. podsumowanie przebiegu.']);
    } finally {
      console.error = err;
      console.log = log;
    }
  });
  test('uruchomienie jako skrypt: bez argumentów kończy się kodem 2 i użyciem (bez sieci)', () => {
    // środowisko przekazane w całości (także zmienna aktywnego mutanta przy pomiarze); bez argumentów nic nie wychodzi do sieci
    const { spawnSync } = require('child_process');
    const script = require('path').join(__dirname, '..', 'scripts', 'quality', 'audit-head.js');
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: process.env });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Usage: EXPECTED_HEAD=/);
  });
  test('check(): wynik błędu odczytu ma pusty verdict', () => {
    assert.equal(check(REPO, '7', ENV, () => { throw new Error('x'); }).verdict, '');
  });
  test('main: podsumowanie trafia do GITHUB_STEP_SUMMARY', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-head-'));
    const summary = path.join(dir, 'summary.md');
    const log = console.log;
    console.log = () => {};
    try {
      main(['--pr', '7', '--repo', REPO], { ...ENV, GITHUB_STEP_SUMMARY: summary }, gh());
    } finally {
      console.log = log;
    }
    assert.match(fs.readFileSync(summary, 'utf8'), /^✅ audit-head: .*\n$/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('komunikaty i granice porównania plików (pomiar mutacyjny)', () => {
  const many = (n, patch) => Array.from({ length: n }, (_, i) => file('dir/f' + String(i).padStart(2, '0') + '.js', patch));

  test('zmiana tylko poprzedniej nazwy (ten sam plik, ta sama łatka) to różnica zmian PR', () => {
    const { in: inp } = mergedPr();
    const renamed = (prev) => [file('scripts/x.js', '@@ -1 +1 @@\n+a', { status: 'renamed', previous_filename: prev })];
    const api = fakeApi({ compare: { [c(2)]: full(renamed('old1.js')), [c(3)]: full(renamed('old2.js')) }, commitFiles: { [c(3)]: full([]) } });
    assert.match(evaluate(inp, api).reason, /zmiany PR różnią się między werdyktem a HEAD: scripts\/x\.js/);
  });
  test('różniące się pliki: w komunikacie najwyżej 10 nazw, posortowane, rozdzielone przecinkiem i spacją', () => {
    const { in: inp } = mergedPr();
    const api = fakeApi({ compare: { [c(2)]: full(many(12, '@@\n+a')), [c(3)]: full(many(12, '@@\n+b')) }, commitFiles: { [c(3)]: full([]) } });
    const names = many(10, '').map(x => x.filename).join(', ');
    assert.equal(evaluate(inp, api).reason, `zmiany PR różnią się między werdyktem a HEAD: ${names}`);
  });
  test('pliki scalenia wspólne z plikami PR: w komunikacie najwyżej 10 nazw rozdzielonych przecinkiem i spacją', () => {
    const { in: inp } = mergedPr();
    const api = fakeApi({ compare: { [c(2)]: full(many(12, '@@\n+a')), [c(3)]: full(many(12, '@@\n+a')) }, commitFiles: { [c(3)]: full(many(12, '@@\n+z')) } });
    const names = many(10, '').map(x => x.filename).join(', ');
    assert.equal(evaluate(inp, api).reason, `scalenie ${s(c(3))} zmienia pliki PR: ${names}`);
  });
  test('plik bez łatki i bez bloba wśród plików z tożsamością: czerwone (każdy plik musi ją mieć)', () => {
    const { in: inp } = mergedPr();
    const bare = { filename: 'bin/x.dat', status: 'modified' };
    for (const [left, right] of [[[bare, PR_FILES[0]], PR_FILES], [PR_FILES, [PR_FILES[0], bare]]]) {
      const api = fakeApi({ compare: { [c(2)]: full(left), [c(3)]: full(right) }, commitFiles: { [c(3)]: full([]) } });
      assert.match(evaluate(inp, api).reason, /plik bez łatki i bez bloba/);
    }
  });
});

describe('brak pola w odpowiedzi API nie jest potwierdzeniem (audyt rundy 1): pary obecne / brak', () => {
  const REPO = 'o/r';
  // c1 (werdykt) <- c2 (HEAD = czyste scalenie bazy m5); później ewentualny komentarz.
  const HEAD = c(2);
  const ENV = { EXPECTED_HEAD: HEAD };
  const FILE = { filename: 'a.js', status: 'modified', patch: '@@ -1 +1 @@\n-x\n+y', sha: 'blob-a' };
  /** Atrapa `gh`: dane w kształcie API; `tweak` zmienia trasy, `nodes` to odpowiedź GraphQL. */
  function gh({ tweak = () => {}, nodes = [{ databaseId: 1, lastEditedAt: null }], extra = [] } = {}) {
    const verdict = { id: 1, body: `/audit-ok\n\nHEAD ${c(1)}${SIG}`, author_association: 'MEMBER', created_at: '2026-12-28T10:00:00Z', performed_via_github_app: { name: GPT_APP } };
    const routes = {
      'repos/o/r': { default_branch: 'main' },
      'repos/o/r/pulls/7': { head: { sha: HEAD }, base: { ref: 'main' }, body: 'Opis', commits: 2 },
      'repos/o/r/git/ref/heads/main': { object: { sha: m(1) } },
      'repos/o/r/pulls/7/commits?per_page=100': [[{ sha: c(1), parents: [{ sha: m(0) }] }, { sha: c(2), parents: [{ sha: c(1) }, { sha: m(5) }] }]],
      'repos/o/r/issues/7/comments?per_page=100': [[verdict, ...extra]],
      [`repos/o/r/compare/${m(1)}...${c(1)}`]: { files: [FILE] },
      [`repos/o/r/compare/${m(1)}...${c(2)}`]: { files: [FILE] },
      [`repos/o/r/commits/${c(2)}`]: { files: [{ filename: 'base-only.js', status: 'modified', patch: '@@\n+z', sha: 'blob-b' }] }
    };
    tweak(routes);
    return args => {
      if (args.includes('graphql')) return JSON.stringify({ data: { repository: { pullRequest: { comments: { pageInfo: { hasNextPage: false }, nodes } } } } });
      return JSON.stringify(routes[args.find(a => a.startsWith('repos/'))]);
    };
  }
  const later = overrides => ({ id: 2, body: '/audit-changes\n\nuwagi', author_association: 'MEMBER', created_at: '2026-12-28T10:05:00Z', performed_via_github_app: null, ...overrides });
  const withoutKey = (object, key) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));
  const red = (result, pattern) => {
    assert.equal(result.ok, false, result.reason);
    assert.match(result.reason, pattern);
  };

  test('układ bazowy (werdykt na c1, HEAD to czyste scalenie bazy) jest zielony', () => {
    const r = check(REPO, '7', ENV, gh());
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.verdict, c(1));
  });

  test('lista plików: poprawna pusta lista scalenia zielona, brak pola albo null czerwone (compare i commit scalenia)', () => {
    assert.equal(check(REPO, '7', ENV, gh({ tweak: r => { r[`repos/o/r/commits/${c(2)}`] = { files: [] }; } })).ok, true);
    for (const bad of [{}, { files: null }]) {
      red(check(REPO, '7', ENV, gh({ tweak: r => { r[`repos/o/r/commits/${c(2)}`] = bad; } })), /błąd odczytu stanu PR: .*files/);
      red(check(REPO, '7', ENV, gh({ tweak: r => { r[`repos/o/r/compare/${m(1)}...${c(2)}`] = bad; } })), /błąd odczytu stanu PR: .*files/);
      red(check(REPO, '7', ENV, gh({ tweak: r => { r[`repos/o/r/compare/${m(1)}...${c(1)}`] = bad; } })), /błąd odczytu stanu PR: .*files/);
    }
  });

  test('znacznik edycji werdyktu: jawny null zielony, brak pola i wpis z datą czerwone', () => {
    assert.equal(check(REPO, '7', ENV, gh({ nodes: [{ databaseId: 1, lastEditedAt: null }] })).ok, true);
    red(check(REPO, '7', ENV, gh({ nodes: [{ databaseId: 1 }] })), /edytowany albo nie ma danych o edycji/);
    red(check(REPO, '7', ENV, gh({ nodes: [] })), /edytowany albo nie ma danych o edycji/);
    red(check(REPO, '7', ENV, gh({ nodes: [{ databaseId: 1, lastEditedAt: '2026-12-28T11:00:00Z' }] })), /edytowany/);
  });

  test('późniejszy /audit-changes: pole author_association obecne (NONE: ignorowany z założenia, MEMBER: cofa), brak pola czerwone', () => {
    const nodes = [{ databaseId: 1, lastEditedAt: null }, { databaseId: 2, lastEditedAt: null }];
    assert.equal(check(REPO, '7', ENV, gh({ nodes, extra: [later({ author_association: 'NONE' })] })).ok, true);
    red(check(REPO, '7', ENV, gh({ nodes, extra: [later({ author_association: 'MEMBER' })] })), /mógł go cofnąć/);
    red(check(REPO, '7', ENV, gh({ nodes, extra: [withoutKey(later(), 'author_association')] })), /błąd odczytu stanu PR: .*author_association/);
    // nieznana wartość (nie „nieuprawniony”): także czerwone
    for (const bad of ['', 'ORG_ADMIN']) red(check(REPO, '7', ENV, gh({ nodes, extra: [later({ author_association: bad })] })), /błąd odczytu stanu PR: .*author_association/);
  });

  test('późniejszy komentarz: brak treści, daty albo aplikacji to czerwone, komplet pól z jawnym null zielony', () => {
    const nodes = [{ databaseId: 1, lastEditedAt: null }, { databaseId: 2, lastEditedAt: null }];
    assert.equal(check(REPO, '7', ENV, gh({ nodes, extra: [later({ body: 'zwykły komentarz' })] })).ok, true);
    for (const key of ['body', 'created_at', 'performed_via_github_app']) {
      red(check(REPO, '7', ENV, gh({ nodes, extra: [withoutKey(later({ body: 'zwykły komentarz' }), key)] })), new RegExp('błąd odczytu stanu PR: .*' + key));
    }
  });

  test('commit bez pola parents albo PR bez pola commits: czerwone zamiast ocenianego łańcucha', () => {
    red(check(REPO, '7', ENV, gh({ tweak: r => { r['repos/o/r/pulls/7/commits?per_page=100'] = [[{ sha: c(1), parents: [{ sha: m(0) }] }, { sha: c(2) }]]; } })), /commit\.parents/);
    red(check(REPO, '7', ENV, gh({ tweak: r => { delete r['repos/o/r/pulls/7'].commits; } })), /pola commits/);
  });
});
