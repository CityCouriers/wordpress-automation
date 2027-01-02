'use strict';

/**
 * Odczyt stanu PR dla kontroli `audit-head` (#345).
 *
 * Stan jest autorytatywny w chwili wykonania, nigdy z payloadu zdarzenia. Źródła:
 *   - REST: PR (HEAD, baza, treść, liczba commitów), lista commitów PR z rodzicami,
 *     komentarze (treść, autor, data, `performed_via_github_app`, którego GraphQL
 *     nie ma), porównanie `baza...sha` i pliki pojedynczego commitu;
 *   - GraphQL: `lastEditedAt` komentarzy PR (REST go nie ma). Komentarz bez
 *     wpisu w odpowiedzi GraphQL dostaje `unknown`, czyli liczy się jak edytowany
 *     (fail-closed), tak jak w bramce zgłoszeń.
 *
 * Każde wywołanie `gh` może rzucić wyjątek; kontrola traktuje go jako czerwony
 * wynik, nigdy jako zielony. Testy podstawiają `gh`, więc nic nie wychodzi do sieci.
 */

const { run, EDIT_UNKNOWN } = require('./issue-audit-fetch');

// `compare` i `GET commits/<sha>` zwracają do 300 plików na odpowiedź (sprawdzone
// wykonaniem: `compare` zwraca wszystkie pliki na stronie 1, kolejne strony mają
// `files: []`). Odpowiedź z 300 plikami może być obcięta, więc jest niepełna.
const FILES_LIMIT = 300;

const COMMENTS_QUERY = `
  query($owner:String!, $name:String!, $number:Int!, $cursor:String) {
    repository(owner:$owner, name:$name) {
      pullRequest(number:$number) {
        comments(first:100, after:$cursor) {
          pageInfo { hasNextPage endCursor }
          nodes { databaseId lastEditedAt }
        }
      }
    }
  }`;

/** Nazwa aplikacji, przez którą powstał komentarz; '' dla `gh` albo przeglądarki. */
function appName(entry) {
  return (entry.performed_via_github_app || {}).name || '';
}

/** Ścieżka refa z zakodowanymi segmentami (nazwa gałęzi może mieć ukośniki). */
function refPath(ref) {
  return String(ref).split('/').map(encodeURIComponent).join('/');
}

/** `lastEditedAt` komentarzy PR po identyfikatorze (`databaseId`), ze wszystkich stron. */
function editedById(repo, pr, gh) {
  const [owner, name] = repo.split('/');
  const edited = new Map();
  let cursor = null;
  for (;;) {
    const args = ['api', 'graphql', '-f', 'query=' + COMMENTS_QUERY, '-F', 'owner=' + owner, '-F', 'name=' + name, '-F', 'number=' + pr];
    // Kursor jako surowy napis (-f): -F rzutowałby wartość wyglądającą na liczbę.
    if (cursor) args.push('-f', 'cursor=' + cursor);
    const page = JSON.parse(gh(args)).data.repository.pullRequest.comments;
    page.nodes.forEach(node => edited.set(node.databaseId, node.lastEditedAt));
    if (!page.pageInfo.hasNextPage) return edited;
    cursor = page.pageInfo.endCursor;
  }
}

/** Komentarze REST ze znacznikiem edycji z GraphQL; brak znacznika = nieznany. */
function readComments(repo, pr, gh) {
  const edited = editedById(repo, pr, gh);
  const pages = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/issues/${pr}/comments?per_page=100`]));
  return [].concat(...pages).map(comment => ({
    id: comment.id,
    body: comment.body || '',
    authorAssociation: comment.author_association || '',
    createdAt: comment.created_at || '',
    app: appName(comment),
    lastEditedAt: edited.has(comment.id) ? edited.get(comment.id) || '' : EDIT_UNKNOWN
  }));
}

/** Commity PR z rodzicami (z API pochodzi do 250 commitów). */
function readCommits(repo, pr, gh) {
  const pages = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr}/commits?per_page=100`]));
  return [].concat(...pages).map(commit => ({
    sha: String(commit.sha).toLowerCase(),
    parents: (commit.parents || []).map(parent => String(parent.sha).toLowerCase())
  }));
}

/** Plik z odpowiedzi API w kształcie, który czyta ocena. */
function fileEntry(file) {
  return {
    filename: file.filename,
    status: file.status,
    previous_filename: file.previous_filename,
    patch: file.patch,
    sha: file.sha
  };
}

/** `{ files, complete }` z odpowiedzi zawierającej listę plików. */
function filesOf(response) {
  const files = (response.files || []).map(fileEntry);
  return { files, complete: files.length < FILES_LIMIT };
}

/**
 * Narzędzia czytające diff: `compare(sha)` (zmiany PR względem ustalonej bazy)
 * i `commitFiles(sha)` (pliki jednego commitu względem pierwszego rodzica).
 * Baza jest ustalona raz (SHA, nie nazwa gałęzi), żeby oba porównania dotyczyły
 * tego samego punktu nawet przy ruchu na gałęzi bazowej.
 */
function makeApi(repo, baseSha, gh) {
  return {
    compare: sha => filesOf(JSON.parse(gh(['api', `repos/${repo}/compare/${baseSha}...${sha}`]))),
    commitFiles: sha => filesOf(JSON.parse(gh(['api', `repos/${repo}/commits/${sha}`])))
  };
}

/**
 * Stan PR w chwili wykonania: `{ input, api }`, gdzie `input` to wejście `evaluate()`.
 * `gh(args)` zwraca standardowe wyjście polecenia jako napis.
 */
function fetchInput(repo, pr, gh = run) {
  const pull = JSON.parse(gh(['api', `repos/${repo}/pulls/${pr}`]));
  const baseSha = JSON.parse(gh(['api', `repos/${repo}/git/ref/heads/${refPath(pull.base.ref)}`])).object.sha;
  const defaultBranch = JSON.parse(gh(['api', `repos/${repo}`])).default_branch;
  const input = {
    headSha: String(pull.head.sha).toLowerCase(),
    baseRef: pull.base.ref,
    defaultBranch,
    prBody: pull.body || '',
    commitCount: pull.commits,
    commits: readCommits(repo, pr, gh),
    comments: readComments(repo, pr, gh)
  };
  return { input, api: makeApi(repo, baseSha, gh) };
}

module.exports = { fetchInput, makeApi, readComments, readCommits, filesOf, refPath, FILES_LIMIT };
