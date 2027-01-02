# Kontrola `audit-head`: werdykt `/audit-ok` obejmuje HEAD

Zgłoszenie: #345. Status: **kontrola informacyjna, niewymagana przez ochronę `main`** (wymaganie jej to zmiana ustawień
repozytorium, decyzja właściciela po zielonym przebiegu próbnym; to zgłoszenie dostarcza samą kontrolę).

## Po co

Reguła właściciela: po samym wciągnięciu `main` do PR, bez zmiany jego treści, werdykt `/audit-ok` obowiązuje dalej i nowy
audyt GPT nie jest potrzebny. Warunek: potwierdza to automat, nie ocena sesji. Ochrona `main` wymaga gałęzi aktualnej
względem `main`, więc bez automatu każde scalenie innego PR-a kosztuje kolejną rundę audytu w każdym otwartym PR.

`audit-head` jest zielona wyłącznie wtedy, gdy ważny werdykt obejmuje aktualny HEAD. **Wyjątek od ponownego audytu GPT
po samym wciągnięciu `main` działa w tym repozytorium tylko przy zielonej `audit-head` na aktualnym HEAD**; deklaracja
autora PR niczego nie zastępuje. Czerwona `audit-head` znaczy: audyt jak dotąd, nowy werdykt na nowym HEAD.

## Kontrakt

Zielone wymaga wszystkich warunków naraz; wszystko inne jest czerwone (fail-closed).

| # | Warunek | Czerwone, gdy |
| --- | --- | --- |
| 1 | HEAD z API równa się HEAD ze zdarzenia (`head_sha` przebiegu); `EXPECTED_HEAD` jest wymagany (pełny SHA) | przebieg dotyczy starszego HEAD; brak, pusty albo niepełny `EXPECTED_HEAD` |
| 1a | PR jest skierowany do gałęzi domyślnej repozytorium | inna baza albo brak danych o bazie (werdykt nie zapisuje bazy, więc po jej zmianie zmiany PR są inne niż audytowane) |
| 2 | Lista commitów PR kompletna (`commits` z PR równa się liczbie z listy, limit API 250) | niepełna lub pusta |
| 3 | Treść PR nie jest podpisana jako ChatGPT | autor audytuje własną zmianę |
| 4 | Najnowszy komentarz z komendą audytu od strony ChatGPT to nieedytowany `/audit-ok`; po nim nie ma komentarza uprawnionego autora, który mógł go cofnąć | brak werdyktu, `/audit-changes`, komentarz edytowany albo bez danych o edycji; komentarz z komendą bez poprawnej daty; po werdykcie wzmianka o `/audit-changes` w dowolnej formie (także niepodpisana, od właściciela, cytowana) albo edytowany komentarz ChatGPT |
| 5 | Werdykt podaje pełny 40-znakowy SHA **dokładnie jednego** commitu PR | skrócony SHA, SHA w dłuższym ciągu, SHA spoza PR, dwa różne commity PR |
| 6 | SHA z werdyktu to HEAD, albo od niego do HEAD prowadzą wyłącznie scalenia gałęzi bazowej | zwykły commit po werdykcie, scalenie dwóch commitów PR, rewrite historii (SHA spoza PR) |
| 7 | Scalenia nie dotykają żadnego pliku PR (także rozwiązany konflikt) | scalenie zmienia plik z diffu PR albo jego poprzednią nazwę |
| 8 | Zmiany PR (`baza...sha`) w obu punktach identyczne per plik: nazwa, status, poprzednia nazwa, łatka bez nagłówków `@@` (plik bez łatki: blob) | inna łatka, inny kontekst łatki, inny blob, plik dodany lub usunięty |
| 9 | Dane kompletne | odpowiedź API z 300 plikami lub więcej (może być obcięta), plik bez łatki i bez bloba, każdy błąd API; brak pola wymaganego przez ocenę (patrz niżej) |

„Ważny werdykt” liczy te same reguły co bramka audytu zgłoszeń: `parseCommand` (`scripts/quality/issue-audit-gate.js`)
i `commentSide` (`scripts/quality/issue-audit-sides.js`): komenda w pierwszej niepustej, niewciętej linii, podpis zgodny
z aplikacją (`_— ChatGPT_` przez „ChatGPT Codex Connector”), autor OWNER, MEMBER albo COLLABORATOR. Komentarz
edytowany po publikacji (`lastEditedAt` z GraphQL; brak danych liczy się jak edycja) nie jest werdyktem. Kolejność komentarzy: data
utworzenia, przy remisie identyfikator. Powód czerwonego wyniku jest zawsze jedną linią (nazwy plików z PR są danymi autora PR,
a linia zaczynająca się od `::` jest poleceniem dla runnera).

**Brak pola w odpowiedzi API nie jest potwierdzeniem** (audyt rundy 1). Odczyt (`audit-head-fetch.js`) nie ma wartości domyślnych,
które czytałyby brak danych jak dobrą wiadomość. Pole wymagane, którego nie ma albo ma zły typ, przerywa odczyt (`odpowiedź API bez
wymaganego pola …`), a `check()` zamienia to na czerwony wynik:

| Pole | Brak pola, `null` albo zły typ | Uzasadnienie |
| --- | --- | --- |
| `files` (`compare`, commit scalenia) | błąd odczytu; poprawne `[]` jest kompletne | brak listy to nie „scalenie nie dotknęło plików” |
| `filename` (niepusta), `status` pliku | błąd odczytu | plik bez nazwy nie zostałby porównany ani dopasowany do plików PR |
| `previous_filename` przy statusie `renamed` i `copied` | wymagana niepusta; przy innych statusach opcjonalna | scalenie dotykające starej ścieżki musi być wykryte |
| `patch`, `sha` (blob) pliku | opcjonalne z definicji API; pusta łatka liczy się jak brak łatki; plik bez łatki i bez bloba jest czerwony | binarne i duże pliki nie mają łatki |
| `lastEditedAt` (GraphQL) | tylko jawny `null` to brak edycji; brak pola, pusty napis, zły typ i brak węzła to `unknown` (czerwone) | |
| `id`, `body`, `created_at` komentarza; `author_association` (tylko znane wartości API: OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, FIRST_TIMER, FIRST_TIME_CONTRIBUTOR, MANNEQUIN, NONE) | błąd odczytu; nieznany napis to nie „nieuprawniony”, tylko brak danych | komentarz bez treści albo bez uprawnienia nie może być pominięty jako „nie cofa werdyktu” |
| `performed_via_github_app` komentarza | jawny `null` (komentarz z `gh` albo przeglądarki) poprawny, brak pola błąd odczytu; obiekt bez `name` błąd | decyduje o stronie komentarza |
| GraphQL: `pageInfo`, `hasNextPage` (wartość logiczna), `endCursor` (niepusty przy następnej stronie), `nodes`; powtórzony `databaseId` | błąd odczytu; powtórzony identyfikator to znacznik nieznany | bez walidacji czytałoby się pierwszą stronę w kółko albo pomijało komentarze |
| `sha`, `parents` (i `sha` rodzica) commitu PR | błąd odczytu | brak rodziców nie znaczy „commit bez rodziców” |
| `head.sha`, `base.ref`, `commits`, `default_branch`, `object.sha` bazy | błąd odczytu | |
| `body` PR | jawny `null` to pusta treść, brak pola błąd odczytu | treść decyduje o podpisie ChatGPT (warunek 3) |

Kolejność odczytu: najpierw REST (treść komentarzy), potem GraphQL (edycja), żeby edycja między odczytami dawała nową treść ze znacznikiem edycji, a nie starą treść z „nieedytowany”.

Pola potwierdzono na żywej odpowiedzi API (komentarze, PR, commity, commit): wszystkie wymagane pola występują zawsze, a `null` tylko tam, gdzie tabela go dopuszcza.

**Jak pisać werdykt.** Jedno pełne SHA commitu PR (HEAD oceniany), np. `HEAD 0123…` w jednej linii. SHA bazy i innych obiektów
(blob) nie przeszkadzają, ale drugi pełny SHA **commitu PR** (np. „poprzednio zaakceptowany …”) czyni werdykt niejednoznacznym,
więc czerwonym; wcześniejsze rundy podawaj skróconym SHA.

## Wyzwalacze i przeliczanie

Job `audit-head` jest w `.github/workflows/review-gate.yml` (ta sama polityka Actions co `review-ack`, bez zmiany ustawień):

- `pull_request_target`: `opened`, `reopened`, `synchronize`, `edited`, `ready_for_review` (oraz dotychczasowe typy `review-ack`);
- `issue_comment`: `created`, `edited`, `deleted`. Job `reevaluate` ponawia wtedy ostatni przebieg dla HEAD PR, więc wynik
  „przeliczony po komentarzu” to ten sam check na tym samym HEAD. Edycja i usunięcie komentarza przeliczają **bez filtra autora**
  (niezależnie od tego, kto edytuje albo usuwa), bo werdykt przestaje być ważny, ktokolwiek to zrobił; nowe komentarze
  (`created`) są filtrowane jak dotąd, żeby obcy nie palili minut Actions;
- `reevaluate` **czeka** na zakończenie trwającego przebiegu (do 300 s) i dopiero go ponawia; przebieg, który się nie kończy,
  kończy job błędem zamiast zostawić wynik sprzed komentarza. Przebiegi w tej samej grupie współbieżności (`review-gate-<PR>`)
  i tak idą po kolei, a w grupie czeka najwyżej jeden, najnowszy, który czyta aktualny stan.

Kod oceny pochodzi z gałęzi domyślnej: `pull_request_target` bez `ref`, sparse-checkout pięciu plików skryptów. Kod PR nie jest
pobierany ani wykonywany. HEAD ze zdarzenia job czyta z `head_sha` przebiegu (API), nie z payloadu.

**Po scaleniu tej zmiany:** `pull_request_target` używa definicji workflow z gałęzi bazowej, a ponowienie przebiegu używa
definicji z chwili jego startu. Otwarte PR-y dostają `audit-head` dopiero po nowym zdarzeniu (push, „Update branch”, edycja
opisu), a nie po ponowieniu starszego przebiegu.

## Dlaczego nie ma jej w agregacie `quality-gate` (AC-5)

`quality-gate` zbiera joby `ci.yml` (`validate`, `secret-scan`) z zdarzenia `pull_request` i ma sens tylko dla kodu PR.
`audit-head` działa na `pull_request_target` w osobnym workflow (jak `review-ack`, którego agregat też nie obejmuje) i zależy
od komentarzy, nie od kodu. Agregat dostaje ją dopiero jako osobna decyzja, jeśli właściciel zechce ją wymagać; wymaganie
idzie przez ochronę `main`, nie przez `needs`.

## Ograniczenia i świadome decyzje

- **Strona autora PR.** PR-y w tym repozytorium nie mają podpisu ani etykiety `by:agent`, więc „strona przeciwna autorowi” jest
  uproszczona: liczy się wyłącznie werdykt od strony ChatGPT, a PR z treścią podpisaną jako ChatGPT nie ma ważnego werdyktu.
  Werdykt agenta lokalnego nigdy nie daje zielonego.
- **Zwykły commit po werdykcie jest czerwony**, także gdy łatka zostaje ta sama (rebase, `amend`, squash zmieniają SHA i też).
- **Scalenie, które dotyka pliku PR, jest czerwone** nawet czyste: reguła jest prosta i ostrożna. Stąd fałszywe czerwone przy
  scaleniu `main` zmieniającym ten sam plik, także w innym miejscu; wtedy nowy werdykt jak dotąd.
- **Rozbicie hunków.** Porównanie łatki bez nagłówków `@@` liczy wszystkie linie łatki; zmiana w `main` między dwiema zmianami PR
  może rozdzielić albo scalić hunki i zmienić łatkę mimo tej samej zmiany: kierunek bezpieczny (czerwone).
- **Zmiana samego trybu pliku** (chmod) nie ma łatki; porównanie widzi ją tylko przez nazwę, status i blob, więc scalenie zmieniające
  wyłącznie tryb pliku PR nie jest wykrywalne. Scalenie z plikiem PR jest i tak czerwone (warunek 7).
- **Komentarz cofnięty przez usunięcie.** Usunięcie późniejszego `/audit-changes` przywraca starszy ważny `/audit-ok` (przeliczenie po
  usunięciu jest bez filtra autora). To zamierzone: usunięty komentarz nie istnieje, a kto może go usunąć, może też napisać nowy werdykt.
- **Inna baza niż domyślna** (PR „na PR”) jest zawsze czerwona, bo kontrola nie wie, względem czego audytowano.
- **Nieaktualne zielone przy nieudanym `reevaluate`** (przebieg dłużej niż 300 s, błąd ponowienia, zgubione zdarzenie): zielone zostaje do
  następnego zdarzenia, a czerwony jest tylko job `reevaluate` (przebieg z gałęzi domyślnej, niepodpięty do PR). Ma znaczenie dopiero,
  gdy kontrola stanie się wymagana; do tego czasu jest informacyjna. Śledzone osobnym zgłoszeniem.
- **Uprawnienia autora werdyktu**: `OWNER`, `MEMBER`, `COLLABORATOR` nie oznacza prawa zapisu; ten sam model ma bramka audytu zgłoszeń.
- **Treść recenzji PR nie jest czytana** (tylko komentarze do PR): `/audit-changes` wpisane w recenzji nie cofnie werdyktu (#383). **Liczba plików nie jest porównywana z `changed_files` PR** (#384).
- **Limity API**: do 250 commitów PR i 300 plików w odpowiedzi; powyżej kontrola jest czerwona (niepełne dane).
- **Znacznik czasu werdyktu nie jest porównywany z czasem commitu**; werdykt wiąże się z commitem przez SHA.
- **Wyciszenia nie ma**: kontrola niczego nie blokuje, dopóki nie jest wymagana; czerwona `audit-head` na PR-ze bez werdyktu jest
  stanem normalnym („audyt jeszcze nie był”).
- **Minuty Actions**: edycje i usunięcia komentarzy nie mają filtra autora, więc ktokolwiek może je wywołać na swoich komentarzach;
  koszt ogranicza grupa współbieżności (jeden przebieg i jeden oczekujący na PR).

## Weryfikacja

- Testy jednostkowe na danych w kształcie API, każdy przypadek zielony z kontrolą ujemną: `test/audit-head.test.js`
  (przypadki (a)–(i) z AC-2), `test/audit-head-fetch.test.js` (odczyt, łączenie z GraphQL, granica plików),
  `test/audit-head-workflow.test.js` (typy zdarzeń, brak kodu PR, lista pobieranych plików z domknięcia `require`, filtr
  i oczekiwanie w `reevaluate`).
- Pomiar mutacyjny Stryker (pliki `scripts/quality/audit-head.js` i `audit-head-fetch.js`): wynik i rozliczenie mutantów w opisie PR.
- Odczyt na prawdziwych danych API (tylko odczyt, zamknięte PR-y; `node scripts/quality/audit-head.js --pr <n>`): zgodne z
  oczekiwaniem zielone dla werdyktu na HEAD oraz dla werdyktu na commicie sprzed czystego „Update branch”; czerwone, gdy `main` zmienił plik PR.
- **Przebieg próbny na żywo (AC-3) wymaga scalonego workflow** i werdyktu, którego nie da się podrobić: komentarz musi powstać przez
  aplikację ChatGPT. Procedura na PR testowym (Draft, jedna zmiana w dokumencie): (1) werdykt ChatGPT z pełnym SHA HEAD: zielone;
  (2) „Update branch” po czyjejś zmianie `main` w innym pliku: zielone na nowym HEAD bez nowego werdyktu; (3) commit z treścią:
  czerwone; (4) po nowym werdykcie zielone, potem edycja werdyktu bez zmiany HEAD: czerwone; (5) ponownie zielone (nowy werdykt),
  usunięcie komentarza: czerwone. Przy każdym kroku wynik czytamy na **bieżącym HEAD** (nie z wcześniejszego stanu) i zapisujemy
  linki do przebiegów w zgłoszeniu.

## Wycofanie

Revert zmian w `review-gate.yml` i usunięcie `scripts/quality/audit-head*.js`. Kontrola nie jest wymagana, więc nic nie blokuje;
błąd w stronę czerwieni oznacza audyt jak dotąd.
