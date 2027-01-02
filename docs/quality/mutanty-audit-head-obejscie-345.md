# Przegląd bezpieczeństwa kontroli `audit-head` (#345), tylko odczyt

Zakres: scripts/quality/audit-head.js, audit-head-fetch.js (+ parseCommand/commentSide/signatureSide), .github/workflows/review-gate.yml (job `audit-head`, zmieniony `reevaluate`).
Metoda: lektura + wykonanie na atrapach (kopie plików w katalog tymczasowy z atrapami, skrypty exp.js, exp2.js, exp3.js; Node 24, bez sieci, `gh` podstawiony atrapą zwracającą dane w kształcie API).

## Co sprawdzono wykonaniem (bez uwag)
- Łańcuch commitów (exp3.js): zwykły commit po werdykcie, zwykły commit między scaleniami, scalenie dwóch commitów PR, scalenie zwykłe commita po scaleniu, rodzic własny zdublowany (V,V), HEAD bez rodzica w PR, zdublowane wpisy commitów, werdykt na root commit: wszystko czerwone albo zielone zgodnie z kontraktem. Octopus i scalenie z odwróconą kolejnością rodziców: zielone tylko gdy API zwróci pustą listę plików scalenia (w rzeczywistości diff wzgl. pierwszego rodzica = baza wskazuje pliki PR, więc byłoby czerwone: fail-closed, o ile `GET commits/<sha>` zwraca diff wzgl. pierwszego rodzica; do potwierdzenia w AC-3).
- Porównanie łatek: przesunięcie samych nagłówków `@@` => zielone (zamierzone), zmiana linii kontekstu => czerwone, pusty diff po obu stronach => zielone, scalenie dotykające `previous_filename` => czerwone, brak wpisu komentarza w GraphQL => czerwone, edytowany najnowszy komentarz z komendą => czerwone, HEAD inny niż EXPECTED_HEAD => czerwone, błąd `gh` => czerwone (exit 1).
- SHA: dopisana kropka (`<sha>.`) i SHA w URL-u są liczone jako SHA werdyktu (zielone); SHA jako część dłuższego ciągu alfanumerycznego nie jest liczony. Wielkość liter normalizowana (`toLowerCase`).
- Workflow: brak `${{ }}` w treści `run:` (tylko `env:`), kod PR nie jest pobierany, EXPECTED_HEAD pochodzi z API przebiegu (`head_sha`), a nie z payloadu; składnia warunku `reevaluate` (nawiasy) poprawna; skrypt jq używa tylko `head_sha` z API (hex).

## Uwagi

### U1. P2, OBEJŚCIE: późniejszy `/audit-changes`, który nie jest rozpoznany jako werdykt GPT, nie czerwieni kontroli
Plik: scripts/quality/audit-head.js:42-48 (`gptCommands`: filtr `commentSide(c) === GPT` i `parseCommand` na BIEŻĄCEJ treści), :55-61.
Wejścia (wykonane, exp.js), zawsze po ważnym `/audit-ok <V>` od ChatGPT, HEAD = scalenie bazy:
- a) komentarz właściciela `/audit-changes\nnie` bez podpisu i bez aplikacji (`app: ''`, `OWNER`) => wynik ZIELONY. Globalna zasada mówi, że linie `/audit-*` wpisuje GPT albo właściciel; bramka zgłoszeń działa tak samo, ale kontrakt #345 mówi „późniejszy `/audit-changes` => czerwone” i nie wyłącza niepodpisanego werdyktu właściciela.
- b) późniejszy `/audit-changes` od GPT, edytowany tak, że przestaje być komendą albo traci podpis (np. treść „ignore\n\n_— ChatGPT_”, `lastEditedAt` ustawione) => komentarz odpada w filtrze PRZED sprawdzeniem `lastEditedAt`, najnowszym werdyktem znów jest stary `/audit-ok` => ZIELONE. Uwaga z kontraktu „edytowany werdykt => czerwone” sprawdza tylko najnowszy komentarz, który nadal jest komendą. To samo dotyczy usunięcia późniejszego `/audit-changes` (wraca starszy `/audit-ok`); to może być zamierzone, ale przy edycji wygląda na lukę, bo edycja jest rozróżnialna (GraphQL `lastEditedAt`).
- c) `/audit-changes` od GPT w formie niekanonicznej (zaczyna się od zdania, cytat `> /audit-changes`, pogrubienie, niewidoczny znak) nie jest komendą => ignorowany => zielone.
Oczekiwane: czerwone (fail-closed) przy jakimkolwiek późniejszym komentarzu strony GPT/właściciela zawierającym `/audit-changes` w dowolnej linii albo przy edytowanym komentarzu GPT, który kiedyś był komendą. Minimalna poprawka: komentarze GPT (podpis + aplikacja) po werdykcie, które są edytowane albo zawierają `/audit-(ok|changes)` gdziekolwiek, dają czerwone; decyzja właściciela, czy niepodpisany `/audit-changes` właściciela ma czerwienić (rekomendacja: tak).

### U2. P2, OBEJŚCIE: zmiana gałęzi bazowej PR po werdykcie na HEAD zostawia zielone
Plik: scripts/quality/audit-head.js:199 (`selected.sha === input.headSha ? '' : coverageProblem`), audit-head-fetch.js:122 (baza czytana, ale nigdzie nie porównywana z bazą werdyktu).
Wejście: ważny `/audit-ok <HEAD>`, potem zdarzenie `pull_request_target: edited` ze zmianą bazy (`main` -> inna gałąź). HEAD i werdykt bez zmian, więc wynik ZIELONY bez żadnego porównania zmian, choć zmiany PR względem nowej bazy są inne niż te, które audytowano. W tym repo PR-y idą do `main`, więc ryzyko rzadkie; jest jednak sprzeczne z „zmiany PR identyczne w obu punktach”. Poprawka: czerwone, gdy `pull.base.ref` jest inna niż `main`/gałąź domyślna albo zapisywać bazę i porównywać (np. wymagać, by `compare(verdict)` i `compare(head)` dla gałęzi domyślnej były wykonane także przy `sha === HEAD`, albo sprawdzać `pull.base.ref === default_branch`).

### U3. P2, OBEJŚCIE (fail-open przy braku danych): brak albo pusty `EXPECTED_HEAD` wyłącza kontrolę „HEAD ze zdarzenia”
Plik: scripts/quality/audit-head.js:223 (`String(env.EXPECTED_HEAD || input.headSha)`), workflow review-gate.yml:136-138.
Wykonane (exp2.js): `EXPECTED_HEAD` nieustawione albo `''` => exit 0, zielone (porównanie HEAD z samym sobą). W workflow `set -euo pipefail` łapie błąd `gh`, ale pusty wynik `--jq '.head_sha'` (lub zmiana skryptu/ zmiennej) daje zielone bez kontroli wyścigu HEAD. Poprawka: w CI (`GITHUB_ACTIONS=true`) albo zawsze brak/pusty EXPECTED_HEAD lub niepasujący do `^[0-9a-f]{40}$` => czerwone (exit 1), a tryb lokalny bez zmiennej tylko z jawną flagą `--no-expected-head`.

### U4. P2, INNE (wstrzyknięcie poleceń workflow przez nazwę pliku z PR)
Plik: scripts/quality/audit-head.js:150, 160, 203-204, 238, 240 (`reason` zawiera nazwy plików PR, wypisywane `console.log` i do `GITHUB_STEP_SUMMARY`).
Wykonane (exp2.js): nazwa pliku `x\n::add-mask::audit` w PR trafia do stdout w osobnej linii `::add-mask::audit`, więc runner ją wykonuje. Nazwa pliku to dane kontrolowane przez autora PR (job działa na `pull_request_target` z tokenem). Skutek ograniczony (maskowanie fragmentów logu, fałszywe adnotacje `::error::`, `::stop-commands::`; `::set-env`/`add-path` wyłączone), ale to nieufne dane w kanale poleceń. Poprawka: przed wypisaniem zamienić `\r`, `\n`, `%`, `::` w fragmentach pochodzących z API (albo wypisywać tylko liczbę plików i JSON-cytowane nazwy), a w podsumowaniu Markdown cytować nazwy w backtickach po usunięciu backticków i znaków nowej linii.

### U5. P2, INNE (nieaktualne zielone po unieważnieniu werdyktu, gdy ponowienie się nie odbędzie)
Plik: .github/workflows/review-gate.yml:170-194.
Po edycji/usunięciu werdyktu stare zielone `audit-head` na HEAD zostaje do końca ponownego przebiegu. Gdy `reevaluate` się nie powiedzie, zielone zostaje na stałe, a czerwony jest tylko sam job `reevaluate` (przebieg z gałęzi domyślnej, niepodpięty do PR): (i) przebieg dla HEAD trwa w stanie innym niż `completed` dłużej niż 300 s (np. czeka w grupie współbieżności, patrz U7) => exit 1, nic nie ponowione; (ii) `POST .../rerun` zwraca błąd (limit 30 dni od startu przebiegu, brak uprawnień) => exit 1; (iii) brak przebiegu dla HEAD => `exit 0` z ostrzeżeniem; (iv) zdarzenie `issue_comment` zgubione przez GitHub. Dziś kontrola jest niewymagana, więc skutek to wprowadzenie w błąd; jeśli właściciel ją uczyni wymaganą, nieaktualne zielone przepuści scalenie po unieważnieniu werdyktu. Rekomendacja (przed uczynieniem wymaganą): dodatkowy odczyt stanu w samym teście/merge-queue albo ponowna ocena w `audit-head` po `workflow_dispatch`/harmonogramie; przynajmniej zapisać to w docs/quality/audit-head.md jako znane ograniczenie.

### U6. P3, OBEJŚCIE (tylko przy anomalii API): brak `created_at` komentarza
Plik: scripts/quality/audit-head.js:39, audit-head-fetch.js:71.
Wykonane (exp2.js): późniejszy `/audit-changes` bez `created_at` dostaje `createdAt: ''`, który w `localeCompare` sortuje się jako najstarszy => `/audit-ok` jest „najnowszy” => ZIELONE. REST zawsze zwraca `created_at`, więc rzadkie, ale sprzeczne z fail-closed. Poprawka: brak/niepoprawny `created_at` (nie ISO-8601) => wyjątek/czerwone, a remisy rozstrzygać po `id` (rosnąco), nie tylko po czasie.

### U7. P3, FAŁSZYWA CZERWIEŃ / opóźnienie (jedna linia na przypadek)
- a) 300 s „zakleszczenie”: `reevaluate` wystartował (trzyma grupę `review-gate-<PR>`), w tym czasie przyszedł push i przebieg `pull_request_target` dla nowego HEAD czeka w grupie jako `pending`; `reevaluate` znajduje ten przebieg dla bieżącego HEAD, czeka na `completed` 300 s (przebieg nie ruszy, póki grupa zajęta) i kończy się błędem; kontrola nowego HEAD pojawia się dopiero po tych 5 minutach. Rozumowanie z semantyki współbieżności GitHuba, niewykonane (brak sieci).
- b) `commitFiles` scalenia z >=300 plikami (długo żyjący PR, „Update branch” po dużym ruchu na `main`) => `complete:false` => czerwone przy każdym długo żyjącym PR (audit-head.js:158, audit-head-fetch.js:98-101).
- c) Scalenie z odwróconą kolejnością rodziców (pierwszy rodzic = baza) jest czerwone, bo diff względem pierwszego rodzica zawiera cały PR (zgodne z fail-closed, zamierzone).
- d) Werdykt ChatGPT z dwoma pełnymi SHA commitów PR (np. lista „reviewed commits”) => czerwone (udokumentowane).

### U8. P3, INNE (wpływ na dostępność, wcześniej istniejące, teraz szerszy zakres zdarzeń)
Współbieżność jest oceniana na poziomie przebiegu, przed `if` jobu, więc KAŻDY komentarz dowolnego użytkownika (także nieuprawnionego) w PR wchodzi do grupy `review-gate-<PR>` i, gdy w grupie trwa przebieg, wypiera oczekujący przebieg `pull_request_target` nowego HEAD (`cancel-in-progress: false` nie chroni przebiegu oczekującego). Wynik: brak kontroli na nowym HEAD (nie zielone) aż do komentarza osoby uprawnionej. Dotyczy też `review-ack`. Nie bezpieczeństwo, ale łatwe do wywołania przez obcego. Rozumowanie, niewykonane.

### U9. P3, INNE (twardnienie): jedyny znacznik edycji to GraphQL `lastEditedAt`
Plik: audit-head-fetch.js:57, 73. REST daje `updated_at`; gdyby GraphQL kiedykolwiek nie ustawił `lastEditedAt` (np. edycja przez API aplikacji), werdykt byłby uznany za nieedytowany. Tani dodatkowy bezpiecznik: `updated_at !== created_at` => traktuj jak edytowany. Niezweryfikowane (brak sieci); krok 4 procedury AC-3 to sprawdzi dla edycji przez UI, proponuję sprawdzić także edycję przez `gh api PATCH`.

### U10. P3, INNE: uprawnienia autora werdyktu
`OWNER/MEMBER/COLLABORATOR` nie oznacza prawa zapisu (członek organizacji lub współpracownik z odczytem, który autoryzuje konektor ChatGPT i każe mu wpisać podpis, może wystawić werdykt). Taki sam model jak w bramce zgłoszeń (komentarz w issue-audit-gate.js:77 to nazywa). W jednoosobowym repo bez znaczenia; do zapisania w ograniczeniach.

## Podsumowanie liczbowe
P0: 0. P1: 0. P2: 5 (OBEJŚCIE 3: U1, U2, U3; INNE 2: U4, U5). P3: 5 (OBEJŚCIE 1: U6; FAŁSZYWA CZERWIEŃ 1: U7; INNE 3: U8, U9, U10).

## Niezweryfikowane założenia o API (do potwierdzenia w AC-3)
1. `GET /commits/<sha>` dla scalenia zwraca pliki względem PIERWSZEGO rodzica; od tego zależy warunek 7 (brak zmian plików PR w scaleniu).
2. `head_sha` przebiegu `pull_request_target` to HEAD PR (na tym opiera się już obecny `reevaluate`).
3. `lastEditedAt` ustawia się przy edycji komentarza zarówno z UI, jak i z API.
