'use strict';

/**
 * #345: spójność `.github/workflows/review-gate.yml` z kontrolą `audit-head`. Test strukturalny
 * na tekście YAML (repozytorium nie ma parsera YAML; ogólne zasady workflow'ów pilnuje
 * test/workflow-hardening.test.js). Reguły to funkcje zwracające listę zarzutów: dla prawdziwego
 * pliku oczekujemy pustej listy, a zmieniona kopia łamiąca regułę musi dać zarzut.
 *
 * Granica: test nie dowodzi zachowania w Actions (to przebieg próbny, AC-3), tylko że zapis
 * nie rozjeżdża się z kontraktem: typy zdarzeń, pobierane pliki skryptu, filtr komentarza,
 * oczekiwanie zamiast cichego pominięcia.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GATE = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'review-gate.yml'), 'utf8').replace(/\r\n/g, '\n');

const withoutComments = text => text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');

/** Tekst joba od linii `  <id>:` do następnego joba; '' gdy go nie ma. */
function jobText(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex(line => line === `  ${id}:`);
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}

/** Typy zdarzenia z linii `types: [...]` pod kluczem zdarzenia. */
function eventTypes(text, event) {
  const m = new RegExp(`^  ${event}:\\n(?:\\s*#.*\\n)*\\s+types: \\[([^\\]]*)\\]`, 'm').exec(text);
  return m ? m[1].split(',').map(x => x.trim()) : [];
}

/** Pliki z `sparse-checkout: |` pierwszego kroku checkout joba. */
function sparseFiles(job) {
  const m = /sparse-checkout: \|\n((?:\s+scripts\/[^\n]+\n)+)/.exec(job);
  return m ? m[1].split('\n').map(x => x.trim()).filter(Boolean) : [];
}

/** Lokalne moduły (`./x`) wymagane przez plik, domknięcie przechodnie, jako ścieżki repo. */
function localRequires(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const m of text.matchAll(/require\('\.\/([\w-]+)(?:\.js)?'\)/g)) {
    localRequires(path.posix.join(path.posix.dirname(file), m[1] + '.js'), seen);
  }
  return seen;
}

/** Reguły spójności; pusta lista = zgodne. */
function checkAuditHead(text) {
  const bad = [];
  const push = (cond, msg) => { if (!cond) bad.push(msg); };
  for (const type of ['opened', 'reopened', 'synchronize', 'edited', 'ready_for_review']) {
    push(eventTypes(text, 'pull_request_target').includes(type), `pull_request_target bez typu ${type}`);
  }
  push(eventTypes(text, 'issue_comment').join() === 'created,edited,deleted', 'issue_comment musi mieć dokładnie created, edited, deleted');

  const job = jobText(text, 'audit-head');
  const code = withoutComments(job);
  push(job !== '', 'brak jobu audit-head');
  push(/name: audit-head\n/.test(code), 'job bez name: audit-head');
  push(/if: github\.event_name == 'pull_request_target'\n/.test(code), 'audit-head nie jest ograniczony do pull_request_target');
  push(!/^\s*(?:ref|repository):/m.test(code), 'audit-head: checkout z ref/repository (kod PR)');
  push(/persist-credentials: false/.test(code), 'audit-head: checkout bez persist-credentials: false');
  push(!/\$\{\{[^}]*\}\}/.test(withoutEnvAndUses(code)), 'audit-head: wyrażenie ${{ }} poza env/uses/with');
  push(/actions\/runs\/\$RUN_ID" --jq '\.head_sha'/.test(code) && /export EXPECTED_HEAD/.test(code), 'audit-head: EXPECTED_HEAD nie pochodzi z head_sha przebiegu');
  push(/set -euo pipefail/.test(code), 'audit-head: brak set -euo pipefail (błąd odczytu HEAD nie może dać zielonego)');
  push(/node scripts\/quality\/audit-head\.js --pr "\$PR"/.test(code), 'audit-head: nie uruchamia scripts/quality/audit-head.js');
  const sparse = sparseFiles(job);
  for (const needed of localRequires('scripts/quality/audit-head.js')) {
    push(sparse.includes(needed), `audit-head: sparse-checkout bez ${needed}`);
  }

  const reevaluate = jobText(text, 'reevaluate');
  const re = withoutComments(reevaluate);
  push(/contains\(fromJSON\('\["edited","deleted"\]'\), github\.event\.action\)/.test(re), 'reevaluate: edited/deleted bez wyjątku od filtra autora');
  push(re.indexOf('"edited","deleted"') < re.indexOf('author_association'), 'reevaluate: filtr autora przed wyjątkiem dla edited/deleted');
  push(/for _ in \$\(seq 1 \d+\)/.test(re) && /sleep \d+/.test(re), 'reevaluate: brak oczekiwania na zakończenie przebiegu');
  push(!/will pick up the current state on its own/.test(re) && !/exit 0\n\s+fi\n\s+gh api -X POST/.test(re), 'reevaluate: ciche pominięcie ponowienia przy trwającym przebiegu');
  push(/if \[ "\$status" != "completed" \]; then\n\s+echo "::error::[^\n]*\n\s+exit 1\n\s+fi/.test(re), 'reevaluate: przebieg, który się nie kończy, nie kończy joba błędem');
  return bad;
}

/** Tekst joba bez bloków `env:`, `with:` i linii `uses:`, w których wyrażenia są dozwolone. */
function withoutEnvAndUses(code) {
  const out = [];
  let skipIndent = -1;
  for (const line of code.split('\n')) {
    const indent = line.length - line.trimStart().length;
    if (skipIndent >= 0 && (line.trim() === '' || indent > skipIndent)) continue;
    skipIndent = -1;
    if (/^\s*(?:- )?(env|with):\s*$/.test(line)) { skipIndent = indent; continue; }
    if (/^\s*(?:- )?uses:/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

describe('review-gate.yml: kontrola audit-head', () => {
  test('prawdziwy workflow spełnia kontrakt #345', () => {
    assert.deepEqual(checkAuditHead(GATE), []);
  });

  test('pozostałe zdarzenia i job review-ack zostają', () => {
    assert.ok(eventTypes(GATE, 'pull_request_target').includes('review_requested'));
    assert.ok(eventTypes(GATE, 'pull_request_target').includes('review_request_removed'));
    assert.match(GATE, /node scripts\/quality\/review-ack\.js --pr "\$PR"/);
    assert.match(GATE, /workflow_dispatch:/);
  });

  test('skrypty kontroli wymagają tylko plików z sparse-checkout (domknięcie require)', () => {
    const required = [...localRequires('scripts/quality/audit-head.js')].sort();
    assert.deepEqual(required, sparseFiles(jobText(GATE, 'audit-head')).sort());
  });
});

describe('kontrole ujemne: zmieniona kopia workflow daje zarzut', () => {
  const broken = (from, to, expected) => {
    assert.ok(GATE.includes(from), 'brak fragmentu do zmiany: ' + from);
    const bad = checkAuditHead(GATE.replace(from, to));
    assert.ok(bad.some(msg => msg.includes(expected)), `${expected}: ${JSON.stringify(bad)}`);
  };

  test('typy zdarzeń', () => {
    broken('types: [created, edited, deleted]', 'types: [created]', 'issue_comment musi mieć');
    broken('types: [created, edited, deleted]', 'types: [created, edited]', 'issue_comment musi mieć');
    broken('types: [created, edited, deleted]', 'types: [created, deleted]', 'issue_comment musi mieć');
    broken('synchronize, edited, ready_for_review,', 'synchronize, ready_for_review,', 'bez typu edited');
    broken('synchronize, edited, ready_for_review,', 'synchronize, edited,', 'bez typu ready_for_review');
  });

  test('job audit-head: checkout kodu PR, brak ograniczenia zdarzenia, brak pliku skryptu', () => {
    broken('          persist-credentials: false\n          sparse-checkout: |\n            scripts/quality/audit-head.js', '          ref: x\n          persist-credentials: false\n          sparse-checkout: |\n            scripts/quality/audit-head.js', 'checkout z ref/repository');
    broken('            scripts/quality/issue-audit-sides.js\n          sparse-checkout-cone-mode: false\n\n      - name: Setup Node.js\n        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: 22\n\n      # The event', '          sparse-checkout-cone-mode: false\n\n      - name: Setup Node.js\n        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0\n        with:\n          node-version: 22\n\n      # The event', 'sparse-checkout bez scripts/quality/issue-audit-sides.js');
    broken("  audit-head:\n    name: audit-head\n    if: github.event_name == 'pull_request_target'", '  audit-head:\n    name: audit-head\n    if: github.event_name != \'x\'', 'nie jest ograniczony do pull_request_target');
    broken('          set -euo pipefail\n          EXPECTED_HEAD', '          EXPECTED_HEAD', 'brak set -euo pipefail');
    broken("--jq '.head_sha')\"\n          export EXPECTED_HEAD", "--jq '.head_sha')\"\n          echo", 'EXPECTED_HEAD nie pochodzi');
    broken('node scripts/quality/audit-head.js --pr "$PR"', 'node scripts/quality/audit-head.js --pr 1', 'nie uruchamia scripts/quality/audit-head.js');
    broken('          EXPECTED_HEAD="$(gh api "repos/$REPO/actions/runs/$RUN_ID"', '          EXPECTED_HEAD="$(gh api "repos/${{ github.repository }}/actions/runs/$RUN_ID"', 'wyrażenie ${{ }} poza env/uses/with');
  });

  test('reevaluate: filtr autora przed wyjątkiem, cichy exit 0, brak błędu po czasie oczekiwania', () => {
    broken('(contains(fromJSON(\'["edited","deleted"]\'), github.event.action) ||', '(', 'edited/deleted bez wyjątku');
    broken('if [ "$status" = "completed" ]; then break; fi\n            sleep 10', 'break', 'brak oczekiwania');
    broken('            exit 1\n          fi\n          gh api -X POST', '            exit 0\n          fi\n          gh api -X POST', 'nie kończy joba błędem');
  });
});
