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
 * Brak pola, którego ocena potrzebuje, nigdy nie czyta się jak potwierdzenie (#345, audyt
 * rundy 1): pole wymagane, którego nie ma albo ma zły typ, to błąd odczytu (`field`),
 * a jawny `null` jest przyjmowany tylko tam, gdzie API go zwraca z definicji (treść PR,
 * aplikacja komentarza, brak edycji w GraphQL). Jedyna wartość domyślna to `EDIT_UNKNOWN`,
 * czyli gałąź czerwona.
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

const isString = value => typeof value === 'string';
const isObject = value => value !== null && typeof value === 'object';
const orNull = test => value => value === null || test(value);
const isNonEmpty = value => isString(value) && value !== '';
// Zamknięty zbiór wartości `author_association` w API GitHuba; inny napis to brak danych, nie „nieuprawniony”.
const ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', 'NONE'];
// Statusy pliku, przy których API podaje poprzednią nazwę.
const MOVED = ['renamed', 'copied'];

/** Pole wymagane: brak albo zły typ to błąd odczytu (czerwone), nigdy wartość domyślna. */
function field(object, key, test, what) {
  const value = isObject(object) ? object[key] : undefined;
  if (!test(value)) throw new Error(`odpowiedź API bez wymaganego pola ${what}`);
  return value;
}

/** Nazwa aplikacji, przez którą powstał komentarz; '' dla `gh` albo przeglądarki (jawny `null`). */
function appName(entry) {
  const app = field(entry, 'performed_via_github_app', orNull(isObject), 'performed_via_github_app');
  return app ? field(app, 'name', isString, 'performed_via_github_app.name') : '';
}

/** Znacznik edycji: jawny `null` to brak edycji, napis to czas edycji, wszystko inne (także brak pola) to nieznany. */
function editedOf(edited, id) {
  const value = edited.get(id);
  if (value === null) return '';
  return isString(value) && value ? value : EDIT_UNKNOWN;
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
    // Powtórzony identyfikator to brak pewności, który wpis jest właściwy: nieznany (czerwone).
    field(page, 'nodes', Array.isArray, 'nodes').forEach(node => edited.set(node.databaseId, edited.has(node.databaseId) ? undefined : node.lastEditedAt));
    const info = field(page, 'pageInfo', isObject, 'pageInfo');
    if (!field(info, 'hasNextPage', value => typeof value === 'boolean', 'pageInfo.hasNextPage')) return edited;
    cursor = field(info, 'endCursor', isNonEmpty, 'pageInfo.endCursor');
  }
}

/**
 * Komentarze REST ze znacznikiem edycji z GraphQL; brak znacznika (także pola) = nieznany.
 * Najpierw REST (treść), potem GraphQL (edycja): edycja między odczytami daje nową treść
 * ze znacznikiem edycji, nie starą treść z „nieedytowany”.
 */
function readComments(repo, pr, gh) {
  const pages = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/issues/${pr}/comments?per_page=100`]));
  const edited = editedById(repo, pr, gh);
  return [].concat(...pages).map(comment => ({
    id: field(comment, 'id', Number.isInteger, 'comment.id'),
    body: field(comment, 'body', isString, 'comment.body'),
    authorAssociation: field(comment, 'author_association', value => ASSOCIATIONS.includes(value), 'comment.author_association'),
    createdAt: field(comment, 'created_at', isString, 'comment.created_at'),
    app: appName(comment),
    lastEditedAt: editedOf(edited, comment.id)
  }));
}

/** Commity PR z rodzicami (z API pochodzi do 250 commitów). */
function readCommits(repo, pr, gh) {
  const pages = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr}/commits?per_page=100`]));
  return [].concat(...pages).map(commit => ({
    sha: field(commit, 'sha', isString, 'commit.sha').toLowerCase(),
    parents: field(commit, 'parents', Array.isArray, 'commit.parents').map(parent => field(parent, 'sha', isString, 'commit.parents.sha').toLowerCase())
  }));
}

/** Plik z odpowiedzi API w kształcie, który czyta ocena. */
function fileEntry(file) {
  return {
    filename: field(file, 'filename', isNonEmpty, 'file.filename'),
    status: field(file, 'status', isString, 'file.status'),
    previous_filename: MOVED.includes(file.status) ? field(file, 'previous_filename', isNonEmpty, 'file.previous_filename') : file.previous_filename,
    // Pusta łatka nie jest treścią zmiany: plik jest wtedy identyfikowany blobem.
    patch: file.patch === '' ? undefined : file.patch,
    sha: file.sha
  };
}

/** `{ files, complete }` z odpowiedzi zawierającej listę plików. */
function filesOf(response) {
  // Brak listy to brak danych, nie pusta lista: poprawne `[]` zostaje kompletne.
  const files = field(response, 'files', Array.isArray, 'files').map(fileEntry);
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
  const baseRef = field(field(pull, 'base', isObject, 'base'), 'ref', isString, 'base.ref');
  const baseObject = JSON.parse(gh(['api', `repos/${repo}/git/ref/heads/${refPath(baseRef)}`]));
  const baseSha = field(field(baseObject, 'object', isObject, 'object'), 'sha', isString, 'object.sha');
  const defaultBranch = field(JSON.parse(gh(['api', `repos/${repo}`])), 'default_branch', isString, 'default_branch');
  const input = {
    headSha: field(field(pull, 'head', isObject, 'head'), 'sha', isString, 'head.sha').toLowerCase(),
    baseRef,
    defaultBranch,
    // Pusta treść PR to jawny `null`; brak pola to brak danych (treść decyduje o podpisie ChatGPT).
    prBody: field(pull, 'body', orNull(isString), 'body') || '',
    commitCount: field(pull, 'commits', Number.isInteger, 'commits'),
    commits: readCommits(repo, pr, gh),
    comments: readComments(repo, pr, gh)
  };
  return { input, api: makeApi(repo, baseSha, gh) };
}

module.exports = { fetchInput, makeApi, readComments, readCommits, filesOf, refPath, FILES_LIMIT };
