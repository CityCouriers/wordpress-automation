#!/usr/bin/env node
'use strict';

/**
 * Kontrola `audit-head` (#345): czy ważny werdykt `/audit-ok` obejmuje HEAD PR.
 *
 * Zielona wyłącznie wtedy, gdy:
 *   1. najnowszy komentarz z komendą audytu od strony GPT (podpis zgodny z aplikacją,
 *      od OWNER/MEMBER/COLLABORATOR) to nieedytowany `/audit-ok`;
 *   2. werdykt podaje pełny 40-znakowy SHA dokładnie jednego commitu PR;
 *   3. ten SHA jest HEAD, albo od niego do HEAD prowadzą wyłącznie scalenia gałęzi
 *      bazowej, które nie dotykają plików PR, a zmiany PR (per plik: nazwa, status,
 *      poprzednia nazwa, łatka bez nagłówków `@@`, bez łatki blob) są w obu punktach
 *      identyczne.
 * Wszystko inne jest czerwone (fail-closed), także błąd odczytu. Szczegóły kontraktu
 * i ograniczenia: docs/quality/audit-head.md.
 *
 * Moduł eksportuje czystą funkcję `evaluate()` (testowaną jednostkowo; dane z API
 * podaje `api`) oraz tryb CLI, który czyta stan przez `gh` i kończy się kodem 1 przy
 * czerwonym wyniku:
 *   EXPECTED_HEAD=<sha> node scripts/quality/audit-head.js --pr <numer> [--repo owner/name]
 */

const fs = require('fs');
const { GPT, GPT_APP, signatureSide, commentSide } = require('./issue-audit-sides');
const { parseCommand, DEFAULT_CONFIG } = require('./issue-audit-gate');
const { fetchInput } = require('./audit-head-fetch');

// Te same reguły komendy i uprawnień co w bramce zgłoszeń (bez jej reszty konfiguracji).
const COMMAND_CONFIG = {
  commandPattern: DEFAULT_CONFIG.commandPattern,
  commandAssociations: DEFAULT_CONFIG.commandAssociations
};

// Pełny SHA commitu: 40 znaków szesnastkowych niebędących częścią dłuższego ciągu.
const SHA_PATTERN = /(?<![0-9A-Za-z_])[0-9A-Fa-f]{40}(?![0-9A-Za-z_])/g;

const short = sha => String(sha).slice(0, 7);
const FULL_SHA = /^[0-9a-f]{40}$/;
// Powód trafia do logu i podsumowania: nazwy plików z PR są danymi autora PR, a linia zaczynająca się od `::`
// jest poleceniem dla runnera. Jedna linia, bez znaków nowej linii.
const oneLine = text => String(text).replace(/[\r\n\u2028\u2029]+/g, ' ');
// Kolejność komentarzy: data utworzenia, przy remisie identyfikator (rosnący w API).
const byCreation = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || (a.id > b.id) - (a.id < b.id);
const hasValidDate = comment => !Number.isNaN(Date.parse(comment.createdAt));
const isEligible = comment => COMMAND_CONFIG.commandAssociations.includes(comment.authorAssociation);
// Komentarz, który brzmi jak głos ChatGPT (aplikacja albo podpis), także gdy nie jest już komendą.
const soundsLikeGpt = comment => comment.app === GPT_APP || signatureSide(comment.body) === GPT;
// Cokolwiek po werdykcie, co mogło go cofnąć: wzmianka o `/audit-changes` w dowolnym miejscu
// (niepodpisana, cytowana, w dalszej linii) albo edytowany komentarz ChatGPT (edycja mogła zdjąć komendę).
const mayRevoke = comment => /\/audit-changes/i.test(String(comment.body)) || (soundsLikeGpt(comment) && Boolean(comment.lastEditedAt));

/** Komentarze z komendą audytu od strony GPT (także edytowane), od najstarszego. */
function gptCommands(comments) {
  return comments
    .filter(isEligible)
    .filter(c => parseCommand(c.body, COMMAND_CONFIG))
    .filter(c => commentSide(c) === GPT)
    .sort(byCreation);
}

/**
 * Najnowszy werdykt: `{ comment }` albo `{ reason }`. Edytowany (także bez danych
 * o edycji) najnowszy komentarz z komendą jest czerwony, nawet gdy starszy `/audit-ok`
 * byłby ważny: edycja mogła zmienić jego sens, więc nie wolno go pominąć.
 */
function latestVerdict(comments) {
  const commands = gptCommands(comments);
  const last = commands[commands.length - 1];
  if (!last) return { reason: 'brak werdyktu /audit-ok ani /audit-changes od strony ChatGPT (podpis zgodny z aplikacją)' };
  if (!commands.every(hasValidDate)) return { reason: 'komentarz z komendą audytu bez poprawnej daty utworzenia, kolejności nie da się ustalić' };
  if (last.lastEditedAt) return { reason: 'najnowszy komentarz z komendą audytu był edytowany albo nie ma danych o edycji' };
  if (parseCommand(last.body, COMMAND_CONFIG) !== 'ok') return { reason: 'najnowszy werdykt to /audit-changes' };
  const revoking = comments.filter(isEligible).filter(comment => (!hasValidDate(comment) || byCreation(comment, last) > 0) && mayRevoke(comment));
  if (revoking.length) return { reason: `po werdykcie jest komentarz, który mógł go cofnąć (wzmianka o /audit-changes albo edytowany komentarz ChatGPT): ${revoking.length}` };
  return { comment: last };
}

/** Commity PR wymienione w werdykcie pełnym SHA (bez powtórzeń). */
function verdictCommits(body, commits) {
  const found = new Set(Array.from(String(body).matchAll(SHA_PATTERN), match => match[0].toLowerCase()));
  return commits.filter(commit => found.has(commit.sha)).map(commit => commit.sha);
}

/** Wejście spójne i kompletne: lista commitów zgadza się z licznikiem PR, HEAD jest w zdarzeniu. */
function inputProblem(input) {
  const { commits, commitCount, headSha, expectedHead, baseRef, defaultBranch } = input;
  if (!headSha || headSha !== expectedHead) return `HEAD PR (${short(headSha)}) inny niż w zdarzeniu (${short(expectedHead)})`;
  if (!commits.length || commits.length !== commitCount) return 'lista commitów PR niekompletna (limit API 250 albo błąd odczytu)';
  // Werdykt nie zapisuje bazy: po zmianie gałęzi bazowej PR zmiany względem nowej bazy są inne niż audytowane.
  if (!baseRef || baseRef !== defaultBranch) return `PR nie jest skierowany do gałęzi domyślnej (${baseRef || 'brak danych'}, domyślna: ${defaultBranch || 'brak danych'})`;
  return '';
}

/** Przodkowie `start` (razem z nim) wśród commitów PR; rodzice spoza PR należą do bazy. */
function ancestorsIn(index, start) {
  const seen = new Set();
  const todo = [start];
  while (todo.length) {
    const sha = todo.pop();
    if (seen.has(sha) || !index.has(sha)) continue;
    seen.add(sha);
    todo.push(...index.get(sha));
  }
  return seen;
}

/** Idzie od HEAD do commitu werdyktu; każdy krok musi być scaleniem bazy z jednym rodzicem w PR. */
function walkBaseMerges(index, verdict, head) {
  const merges = [];
  let current = head;
  while (current !== verdict) {
    const parents = index.get(current);
    const own = parents.filter(parent => index.has(parent));
    if (parents.length < 2 || own.length !== 1) return { reason: `commit ${short(current)} po werdykcie nie jest scaleniem gałęzi bazowej` };
    merges.push(current);
    current = own[0];
  }
  return { merges };
}

/** Scalenia bazy między werdyktem a HEAD (`{ merges }`) albo powód, że to nie same scalenia. */
function baseMergeChain(commits, verdict, head) {
  const index = new Map(commits.map(commit => [commit.sha, commit.parents]));
  if (!index.has(verdict) || !index.has(head)) return { reason: 'commit werdyktu albo HEAD nie należy do commitów PR' };
  if (ancestorsIn(index, head).size !== index.size) return { reason: 'commity PR nie wynikają z HEAD (lista niespójna, HEAD przesunięty)' };
  // Każdy commit PR jest przodkiem HEAD (sprawdzone wyżej), a scalenie z łańcucha ma dokładnie jednego
  // rodzica w PR, więc commitów poza łańcuchem i przodkami werdyktu być nie może.
  return walkBaseMerges(index, verdict, head);
}

/** Treść łatki bez nagłówków hunków (`@@ -a,b +c,d @@ sekcja`), które zależą od numerów linii. */
function patchBody(patch) {
  return String(patch).split('\n').filter(line => !line.startsWith('@@ ')).join('\n');
}

/** Tożsamość pliku zmian PR; plik bez łatki (binarny, duży) identyfikuje blob. */
function fileIdentity(file) {
  const content = typeof file.patch === 'string' ? 'patch:' + patchBody(file.patch) : 'blob:' + (file.sha || '');
  return JSON.stringify([file.filename, file.status, file.previous_filename || '', content]);
}

/** Nazwy plików (także poprzednie), których dotyczy lista. */
function namesOf(files) {
  return new Set(files.flatMap(file => [file.filename, file.previous_filename].filter(Boolean)));
}

/** Pliki z różnicą tożsamości między dwiema listami, posortowane. */
function differingFiles(before, after) {
  const identities = files => new Map(files.map(file => [file.filename, fileIdentity(file)]));
  const a = identities(before);
  const b = identities(after);
  return [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name)).sort();
}

/** Plik bez łatki i bez bloba nie ma tożsamości: porównanie byłoby puste (fail-closed). */
function hasIdentity(file) {
  return typeof file.patch === 'string' || Boolean(file.sha);
}

/** Zmiany PR w obu punktach muszą być identyczne; `''` gdy są, inaczej powód. */
function diffProblem(atVerdict, atHead) {
  if (!atVerdict.complete || !atHead.complete) return 'lista plików z API niepełna (limit odpowiedzi), zmian PR nie da się porównać';
  if (![...atVerdict.files, ...atHead.files].every(hasIdentity)) return 'plik bez łatki i bez bloba, zmian PR nie da się porównać';
  const changed = differingFiles(atVerdict.files, atHead.files);
  return changed.length ? `zmiany PR różnią się między werdyktem a HEAD: ${changed.slice(0, 10).join(', ')}` : '';
}

/** Scalenia, które dotykają plików PR (także rozwiązany konflikt), albo niepełne dane: powód lub ''. */
function mergeProblem(merges, prFiles, api) {
  const prNames = namesOf(prFiles);
  for (const sha of merges) {
    const touched = api.commitFiles(sha);
    if (!touched.complete) return `lista plików scalenia ${short(sha)} niepełna`;
    const hit = [...namesOf(touched.files)].filter(name => prNames.has(name));
    if (hit.length) return `scalenie ${short(sha)} zmienia pliki PR: ${hit.slice(0, 10).join(', ')}`;
  }
  return '';
}

/** Od werdyktu do HEAD: same scalenia bazy, bez zmian w plikach PR, zmiany PR identyczne. */
function coverageProblem(input, api, verdict) {
  const chain = baseMergeChain(input.commits, verdict, input.headSha);
  if (chain.reason) return chain.reason;
  const atVerdict = api.compare(verdict);
  const atHead = api.compare(input.headSha);
  return diffProblem(atVerdict, atHead) || mergeProblem(chain.merges, atHead.files, api);
}

/** Werdykt PR: `{ sha, comment }` albo `{ reason }`. PR podpisany przez ChatGPT nie ma strony przeciwnej. */
function selectVerdict(input) {
  const problem = inputProblem(input);
  if (problem) return { reason: problem };
  if (signatureSide(input.prBody) === GPT) return { reason: 'treść PR podpisana przez ChatGPT: audytu GPT nie robi jej autor' };
  const verdict = latestVerdict(input.comments);
  if (verdict.reason) return verdict;
  const shas = verdictCommits(verdict.comment.body, input.commits);
  if (shas.length !== 1) return { reason: `werdykt musi podawać pełny SHA dokładnie jednego commitu PR (znaleziono ${shas.length})` };
  return { sha: shas[0], comment: verdict.comment };
}

/**
 * @param {object} input
 * @param {string} input.headSha        HEAD PR odczytany z API
 * @param {string} input.expectedHead   HEAD ze zdarzenia (inny = czerwone)
 * @param {string} input.prBody         treść PR
 * @param {number} input.commitCount    liczba commitów PR z API (`commits`)
 * @param {Array}  input.commits        `{ sha, parents }` commitów PR
 * @param {Array}  input.comments       `{ id, body, authorAssociation, createdAt, app, lastEditedAt }`
 * @param {{compare: Function, commitFiles: Function}} api  zwracają `{ files, complete }`
 * @returns {{ok: boolean, reason: string, verdict: string, summary: string}}
 */
function evaluate(input, api) {
  const selected = selectVerdict(input);
  const reason = oneLine(selected.reason || (selected.sha === input.headSha ? '' : coverageProblem(input, api, selected.sha)));
  const ok = !reason;
  const head = short(input.headSha);
  const summary = ok
    ? `✅ audit-head: /audit-ok (${short(selected.sha)}) obejmuje HEAD ${head}.`
    : `❌ audit-head: ${reason}. Potrzebny nowy /audit-ok z pełnym SHA HEAD (${head}).`;
  return { ok, reason, verdict: selected.sha || '', summary };
}

// --- CLI ---------------------------------------------------------------------

function parseArgs(argv) {
  const args = {};
  argv.forEach((arg, i) => {
    if (arg === '--pr') args.pr = argv[i + 1];
    else if (arg === '--repo') args.repo = argv[i + 1];
  });
  return args;
}

/** Wynik oceny dla PR; każdy błąd odczytu jest czerwonym wynikiem. */
function redResult(reason) {
  const clean = oneLine(reason);
  return { ok: false, reason: clean, verdict: '', summary: `❌ audit-head: ${clean}.` };
}

function check(repo, pr, env, gh) {
  // HEAD ze zdarzenia jest wymagany: bez niego porównanie HEAD z samym sobą byłoby zawsze zielone.
  const expectedHead = String(env.EXPECTED_HEAD).toLowerCase();
  if (!FULL_SHA.test(expectedHead)) return redResult('brak albo niepoprawny EXPECTED_HEAD (wymagany pełny SHA HEAD ze zdarzenia)');
  try {
    const { input, api } = fetchInput(repo, pr, gh);
    return evaluate({ ...input, expectedHead }, api);
  } catch (error) {
    return redResult('błąd odczytu stanu PR: ' + String(error && error.message).split(/\r?\n/)[0]);
  }
}

function main(argv, env = process.env, gh) {
  const args = parseArgs(argv);
  const repo = args.repo || env.GITHUB_REPOSITORY;
  if (!/^\d+$/.test(args.pr) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error('Usage: EXPECTED_HEAD=<sha> node scripts/quality/audit-head.js --pr <number> [--repo owner/name]');
    return 2;
  }
  const result = check(repo, args.pr, env, gh);
  console.log(result.summary);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, result.summary + '\n');
  if (!result.ok) console.error('::error::audit-head czerwone; zob. podsumowanie przebiegu.');
  return result.ok ? 0 : 1;
}

// Flagi są szukane w całej liście: pierwsze dwa elementy to ścieżki node i skryptu, nigdy flagi.
if (require.main === module) process.exit(main(process.argv));

module.exports = { evaluate, main, check, latestVerdict, verdictCommits, baseMergeChain, patchBody, fileIdentity };
