# Rozliczenie mutantów `scripts/quality/audit-head.js` i `audit-head-fetch.js` (#345)

Oba pliki są nowe, więc nie ma kontroli zerowej (nie ma kodu sprzed zmiany): testy i pomiar powstały razem z kodem, a mutanty
zabijano przed commitem. Testy: `test/audit-head.test.js`, `test/audit-head-fetch.test.js`, `test/audit-head-workflow.test.js`
(ten ostatni nie ładuje skryptów, pilnuje workflow).

## Pomiar

Stryker, runner `command` (`node --test` na trzech plikach testów), `coverageAnalysis: off`, `timeoutMS` 60 s, własna konfiguracja na kopii
poza drzewem roboczym (nie `stryker.config.json` z repozytorium: to konfiguracja potoku `src/*.gs` ze strażnikiem izolacji;
precedens: [mutanty-apps-script-compare-318.md](mutanty-apps-script-compare-318.md)). Skrypty są w JavaScripcie i nie zapisują ani nie
usuwają plików, ale pomiar na kopii wykonano mimo to. Windows 11, Node 24.15.0. Przed każdym startem zapas pamięci
(limit zatwierdzenia minus zatwierdzone) co najmniej 20 GB; pomiary z 4 procesami (poniżej progu 8, bez zawiadamiania koordynatora).

| Pomiar | Stan | Wynik |
| --- | --- | --- |
| 1. pierwszy (4 procesy) | pierwsza wersja kodu i testów | 428 mutantów: 36 ocalałych, 8 Timeout |
| 2. po testach zabijających ocalałych i usunięciu martwego kodu | j.w. | 2 ocalałe (test uruchamiania jako skrypt nie przekazywał zmiennej aktywnego mutanta do procesu potomnego), 5 Timeout |
| 3. po poprawkach z przeglądu „spróbuj to obejść” | kod jak w pomiarze 4 po kolejnych poprawkach testów | 8 ocalałych (granice wyrażeń regularnych, kolejność komentarzy, jeden równoważny zapis), 5 Timeout |
| 4. jednoprocesowy (1 proces) | kod sha256 `f34683e68ff734ec88d1ea45d73527ac6cc0bca57a090a8d12c93741b50d4d99` | 479 mutantów: 473 zabite, 1 ocalały (warunek w `byCreation`), 5 Timeout; raport sha256 `127bd12418ae33b218e9ade741fe93f8c6b0de02173efd1fd46c579238da0321` |
| **5. końcowy (4 procesy)** | kod j.w., testy `audit-head.test.js` sha256 `ae3a0dc0ac91be219fce1d38d801818e126a6976d3fc2bf1fb7d933367d219ee`, `audit-head-fetch.test.js` `60833f0c56bbb88831290d332615c06607c23843ecdadbb361a3f47fdab18a6f`, `audit-head-workflow.test.js` `2e1bb04eefc5d64748a052be7b168e7bec18e5c3a8684df88d519678793204ca` (kopia identyczna z drzewem, sprawdzone `cmp`) | **479 mutantów: 474 zabitych, 5 Timeout, 0 ocalałych**; raport sha256 `4e547b598f55fa4d6050aa2861147394b7140db885a49c0cf0252fcf05dc88e7` |

Pliki kodu w pomiarach 4 i 5 (pomiar 6 poniżej zmienił tylko `audit-head-fetch.js`): `audit-head.js` sha256 `f34683e68ff734ec88d1ea45d73527ac6cc0bca57a090a8d12c93741b50d4d99`, `audit-head-fetch.js` sha256 `0242a32a40b3a6f3e3e06b7479c32b587d80962128336582554bd883d7b7edb5`.

| 6. runda 2 audytu GPT (4 procesy, cały zakres) | po poprawce braków pól (niżej): `audit-head-fetch.js` sha256 `920075c9be786c6efd5d34d6b34ec0138c5d31ae7523b389e66b4d6fd72a26b1`, `audit-head.js` bez zmian (`f34683e6…4d99`), testy `audit-head-fetch.test.js` `6f29c170d41763a92f76446302e06b579ea008e9c7bd6198850137f355733de2`, `audit-head.test.js` `0223dabb776b75882650bd0d7bf9f21db88def4dbd0b34ad4ce96a05ae51bead`, `audit-head-workflow.test.js` bez zmian (kopia identyczna z drzewem, `cmp`) | **525 mutantów: 520 zabitych, 5 Timeout, 0 ocalałych**; raport sha256 `0a645183dd5b2768e66dbeb72a4db02771c67f7261273a9203f6491d1f01a6dc` |
| 6a. powtórka jednoprocesowa samego `audit-head-fetch.js` | j.w. | 162 mutanty: 159 zabitych, 3 Timeout (te same co w pomiarze 6), 0 ocalałych; raport sha256 `2173ea96c62b4f291757f6cf46140fbd48cf75a6bb1fa531683d74cf9d934dce` |

| 7. runda 2, po drugim utwardzeniu (przegląd niezależny: `author_association` tylko znane wartości, kolejność odczytu REST przed GraphQL, walidacja `pageInfo`, `previous_filename` przy `renamed`/`copied`, niepusta nazwa, pusta łatka jako brak, powtórzony `databaseId`) | `audit-head-fetch.js` sha256 `5745c18d59a3e663fdefa08c223c0a5acf3fc67ece797b54e999fb356ecd2bf8`, `audit-head.js` bez zmian, testy `audit-head-fetch.test.js` `2e806c92b1216840a480a5f678d06190383faeecc2ef8a85da4ccc2124596958`, `audit-head.test.js` `d07dc95c1acadab0698f9989e005f60fb4f80316a9e7dda6b0d9edcea83a5fb6`, `audit-head-workflow.test.js` bez zmian (kopia identyczna z drzewem, `cmp`) | **564 mutanty: 561 zabitych, 3 Timeout, 0 ocalałych**; raport sha256 `17e5c3fe092a2f077b62ceccc673f3bad5588d6e17eb86b65d4afda83464685d` |
| 7a. powtórka jednoprocesowa samego `audit-head-fetch.js` | j.w. | 201 mutantów: 200 zabitych, 1 Timeout (wiersz 82:12, puste ciało `for (;;)`), 0 ocalałych; raport sha256 `659672a2e48afe34ed2f43921a68946d476e296d9420ae5982a6e93fcf21e08b` |

Po walidacji `pageInfo` dwa timeouty `hasNextPage` (pomiar 6) są wykrywane błędem odczytu, więc zostają trzy timeouty, wszystkie z pustym ciałem pętli (`audit-head-fetch.js` 82:12, `audit-head.js` 99:23 i 112:31).

Pierwszy bieg pomiaru 6 pozostawił jednego ocalałego (etykieta błędu `performed_via_github_app.name`, napis niesprawdzany w teście); zabity asercją na komunikat, pomiar powtórzono na stanie końcowym (wiersz 6).

Pomiar 4 był przed dodaniem jednego testu (kolejność komentarzy o tym samym czasie); kod w pomiarach 4 i 5 jest ten sam.

Poprawki kodu dla mutantów (kod martwy albo równoważny zastąpiono prostszym, zamiast uznawać mutanty za równoważne):
- sprawdzenie liczby commitów poza łańcuchem scaleń było nieosiągalne (każdy commit PR jest przodkiem HEAD, a scalenie z łańcucha ma dokładnie
  jednego rodzica w PR), więc usunięte;
- `|| []` dla `match` zastąpione `matchAll`; `|| ''` w walidacji argumentów i `EXPECTED_HEAD` usunięte (`test(undefined)` i `String(undefined)` dają
  wynik niepasujący, czyli tę samą czerwień); pętla `for` w `parseArgs` zastąpiona `forEach` (mutant `<=` był równoważny, mutanty `i--` dawały
  pętle nieskończone).

**Żaden mutant nie został uznany za równoważny**, więc osobny audyt równoważności nie jest potrzebny.

## Poprawka rundy 2 (audyt GPT rundy 1): brak pola nie jest potwierdzeniem

Audyt wskazał dwa miejsca, gdzie brak pola w odpowiedzi API czytał się jak potwierdzenie (brak listy plików jako kompletna pusta lista; brak `lastEditedAt` jak brak edycji). Przejrzano wszystkie wartości domyślne w `audit-head-fetch.js` i rozstrzygnięto je jedną regułą: pole wymagane, którego nie ma albo ma zły typ, przerywa odczyt (czerwone); jawny `null` jest przyjmowany tylko tam, gdzie API go zwraca z definicji. Tabela pól: [audit-head.md](audit-head.md). Trzeci przypadek tej samej klasy (brak `author_association` odrzucał późniejszy `/audit-changes` jako nieuprawniony) naprawiony tą samą regułą. Testy parami (pole obecne / brak) w `test/audit-head-fetch.test.js` i end-to-end w `test/audit-head.test.js`; 11 z nich pada na kodzie sprzed poprawki (sprawdzone wykonaniem).

## Timeouty

Pięć mutantów kończy się limitem czasu (w pomiarze 6 numery wierszy `audit-head-fetch.js` przesunęły się o 25: 52:12 → 77:12, 58:9 → 83:9; pętle bez zmian): `scripts/quality/audit-head-fetch.js` 52:12 (puste ciało `for (;;)` w `editedById`), 58:9 (warunek
`hasNextPage` bez negacji oraz zastąpiony `false`), `scripts/quality/audit-head.js` 99:23 (puste ciało `while (todo.length)` w `ancestorsIn`)
i 112:31 (puste ciało `while (current !== verdict)` w `walkBaseMerges`). Trzy dowody wymagane regułą właściciela (pkt 7 sekcji „Mutacje najpierw”):

- **(a) z kodu:** w czterech pętlach ciało nie zmienia stanu warunku (`todo`, `current` i `verdict` są stałe; `for (;;)` nie ma wyjścia). W mutantach 58:9
  wyjście z pętli zależy od `hasNextPage`: testy w `audit-head.test.js` (`check()` i CLI) używają atrapy `gh`, która zawsze zwraca tę samą
  stronę z `hasNextPage: false`, więc po zmianie warunku pętla nie kończy się dla wejścia z testu.
- **(b) powtórka pojedynczo:** pomiar 4 (jeden proces, bez równoległości) zgłosił te same pięć mutantów jako Timeout.
- **(c) ocena osobnego agenta** (świeży kontekst, tylko odczyt; kopie z wprowadzonym mutantem i każdy z 93 testów uruchomiony osobno z limitem
  20 s, raport lokalny sha256 `199eef574da6543f552663b7fb0423dd75fedd2b8bb5db8e029dd1b638cbf30d`): wszystkie pięć to nieskończone pętle dla wejścia z testu
  (werdykt TAK). Zastrzeżenie: mutanty 58:9 są też wykrywane szybko wyjątkiem w `audit-head-fetch.test.js` (atrapa wyczerpuje strony i
  `JSON.parse(undefined)` rzuca), a limit czasu pochodzi z testów `check()`. Wykrycie jest więc realne także bez reguły o limicie czasu.

**Stan po rundzie 2.** Po walidacji `pageInfo` (pomiar 7) zostają trzy timeouty z pustym ciałem pętli: `audit-head-fetch.js` 82:12, `audit-head.js` 99:23 i 112:31. Dowody (a) i (b) jak wyżej (powtórka jednoprocesowa: wiersz 7a oraz pomiar 4). Dowód (c): niezależny przegląd rundy 2 (HEAD `3286952`, raport lokalny sha256 `b6ad329ba4d9714b3b6833786625203afbc0590d02259474dae0685f3a625899`) potwierdził wykonaniem, że przy pustym ciele `for (;;)` zawiesza się 20 testów i żaden nie kończy się błędem, a oba dawne mutanty `hasNextPage` były też wykrywane szybko błędem (po walidacji `pageInfo` nie są już limitem czasu). Ten przegląd dotyczył kodu sprzed drugiego utwardzenia. Dla bieżącego HEAD `bcd905f` dowód (c) wydał osobny przegląd delty (raport lokalny sha256 `8d751c7587639351d809e1c9425f448aa390845b554da244bf41ff669b4f2755`): wszystkie trzy mutanty (82:12, 99:23, 112:31) to nieskończone pętle dla wejścia z testu (werdykt TAK); każdy z 120 testów uruchomiony osobno z limitem 20 s, zawiesza się odpowiednio 24, 34 i 32 testy, żaden test nie kończy się błędem zamiast zawieszeniem.

## Przegląd „spróbuj to obejść”

Zmiana dotyka kontroli CI, więc przeszła niezależny przegląd (osobny agent, tylko odczyt, świeży kontekst, dostał kod, workflow i jedno zdanie o tym,
co kontrola ma zatrzymywać). Raport: [mutanty-audit-head-obejscie-345.md](mutanty-audit-head-obejscie-345.md) (kopia z zamienioną ścieżką
katalogu tymczasowego; oryginał sha256 `71485b113b650447d89c786d2840e4ac32effab16cef508efa48da6819cc7996`). Wynik: 0 P0, 0 P1, 5 P2, 5 P3.

| Uwaga | Poziom, rodzaj | Rozliczenie |
| --- | --- | --- |
| U1: późniejszy `/audit-changes` niepodpisany, niekanoniczny albo z komentarza edytowanego do postaci niebędącej komendą zostawiał zielone | P2, obejście | naprawione w tym PR: po werdykcie wzmianka o `/audit-changes` w dowolnej formie od uprawnionego autora albo edytowany komentarz ChatGPT daje czerwone (testy w `audit-head.test.js`) |
| U2: zmiana bazy PR po werdykcie na HEAD zostawiała zielone | P2, obejście | naprawione: PR musi być skierowany do gałęzi domyślnej, inaczej czerwone |
| U3: brak albo pusty `EXPECTED_HEAD` dawał zielone | P2, obejście | naprawione: wymagany pełny SHA, inaczej czerwone |
| U4: nazwa pliku z nową linią i `::add-mask::` trafiała do logu jako polecenie runnera | P2 | naprawione: powód zawsze w jednej linii |
| U5: nieaktualne zielone, gdy `reevaluate` nie ponowi przebiegu | P2 | zgłoszenie #378 (ograniczenie opisane w `audit-head.md`) |
| U6: `/audit-changes` bez `created_at` dawał zielone | P3, obejście | naprawione: brak poprawnej daty komendy to czerwone, remis rozstrzyga `id` |
| U7a: `reevaluate` czeka 300 s na przebieg z tej samej grupy współbieżności | P3 | zgłoszenie #379 |
| U7b–d: scalenie z co najmniej 300 plikami, odwrócone rodzice, dwa SHA w werdykcie | P3, fałszywa czerwień | zamierzone (fail-closed), opisane w `audit-head.md` |
| U8: komentarz dowolnego użytkownika wypiera oczekujący przebieg nowego HEAD | P3 | zgłoszenie #380 |
| U9: REST `updated_at` jako dodatkowy znacznik edycji | P3 | zgłoszenie #381 |
| U10: `OWNER`/`MEMBER`/`COLLABORATOR` nie oznacza prawa zapisu | P3 | ograniczenie opisane w `audit-head.md` (ten sam model ma bramka zgłoszeń) |

Założenia o API, których nie dało się sprawdzić bez przebiegu na żywo (do potwierdzenia w AC-3): `GET /commits/<sha>` dla scalenia zwraca pliki względem
pierwszego rodzica; `head_sha` przebiegu `pull_request_target` to HEAD PR; `lastEditedAt` ustawia się także przy edycji przez API.

## Przegląd rundy 2

Niezależne przeglądy po audycie GPT rundy 1 (osobne przebiegi, świeży kontekst, tylko odczyt):

| Przegląd | Wynik | Rozliczenie |
| --- | --- | --- |
| HEAD `3286952` (raport lokalny sha256 `b6ad329ba4d9714b3b6833786625203afbc0590d02259474dae0685f3a625899`) | 0 P0, 0 P1, 1 P2, 6 P3 | naprawione w PR (`bcd905f`): znane wartości `author_association`, kolejność odczytu REST przed GraphQL, walidacja `pageInfo`, `previous_filename` przy `renamed`/`copied`, niepusta nazwa pliku i pusta łatka jako brak, powtórzony `databaseId`; osobne zgłoszenia: #383 (treść recenzji PR), #384 (`changed_files`) |
| delta `3286952..bcd905f` (raport lokalny sha256 `8d751c7587639351d809e1c9425f448aa390845b554da244bf41ff669b4f2755`) | 0 P0, 0 P1, 0 P2, 2 P3 | brak fałszywej czerwieni na żywym API (1031 komentarzy, 414 komentarzy do kodu, `compare` z 251 plikami) i brak nowego fail-open; osobne zgłoszenia: #385 (powtarzający się `endCursor` zapętla odczyt do limitu czasu jobu, wynik i tak czerwony), #386 (status `copied` a `previous_filename`, niezweryfikowane) |

Uwaga informacyjna z przeglądu delty: tytuł testu „pusta łatka to łatka” w `test/audit-head.test.js` dotyczy `evaluate()` z danymi podanymi wprost, a ścieżka z API (`fileEntry`) traktuje pustą łatkę jak brak łatki; oba zachowania są poprawne i osobno przetestowane.

## Czego nie rozliczono

- Pomiar dotyczy Windows; wynik testów na Linuksie to CI (te same testy, bez zależności od platformy; test uruchamiania jako skrypt używa `process.execPath`).
- Przebieg próbny na żywo (AC-3) wymaga scalonego workflow i werdyktu od aplikacji ChatGPT; procedura w [audit-head.md](audit-head.md).

## Kopie pomiarowe

Kopia pomiarowa poza drzewem roboczym (jedna, z raportami i katalogiem `.stryker-tmp`) zostaje zgłoszona do usunięcia po zakończeniu pomiaru
(decyzja właściciela z 2026-11-22).
