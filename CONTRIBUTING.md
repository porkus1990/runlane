# Mitentwickeln

[English](docs/en/contributing.md)

Verwende Node.js ab 22.18 und die pnpm-Version aus `package.json`. Unter Linux und WSL verwenden die Make-Ziele `flock`.

```sh
pnpm install --frozen-lockfile
make dev
```

Arbeite auf einem eigenen Branch. Beschreibe im Pull Request den Anwendungsfall, die Änderung und die durchgeführten Tests. Verwende für Screenshots ein Beispielprojekt mit erfundenen Daten. Prüfe vor dem ersten Commit deine lokale Git-Identität, wenn du deine E-Mail-Adresse privat halten möchtest.

## Prüfungen

```sh
make typecheck
make test
make coverage
make lint
make build
pnpm exec playwright install chromium
make e2e
```

`make coverage` (`pnpm test:coverage`) führt die Tests mit v8-Coverage aus, schreibt den Bericht nach `coverage/` (nicht versioniert) und scheitert unter den Mindestwerten in `vitest.config.ts` (Zeilen 72, Anweisungen 70, Funktionen 58, Zweige 59 Prozent). Die Werte stammen vom Ist-Stand minus 1 Prozentpunkt und werden nur angehoben. Die CI ruft `pnpm test:coverage` auf und sichert `coverage/lcov.info` und `coverage/coverage-summary.json` als Artefakt `coverage`.

## CI-Übersicht

Workflows liegen in `.github/workflows/`; alle Actions sind auf einen vollen Commit-SHA gepinnt (`node scripts/check-workflows.mjs` prüft das, dazu Berechtigungen und das Verbot von `pull_request_target`). Nur `pull_request`, keine Geheimnisse für Code aus Pull Requests.

| Workflow / Job | Prüft |
|---|---|
| `ci.yml` / `check` | `pnpm audit --prod`, Typen, Lint, Workflow-Wächter, **Lizenzprüfung** (`pnpm check:licenses`), Tests mit Coverage-Schwellen, Build, **Bündelgröße** (`pnpm check:bundle`), **Backup- und Restore-Test** mit Signaturprüfung (`deploy/enterprise/check-backup.sh`, braucht `gpg`), Browser-Tests |
| `ci.yml` / `docker` | Image bauen, **gehärteter Start** (schreibgeschütztes Wurzeldateisystem, tmpfs, Grenzen, anonymes `/ready` nur mit Status; `deploy/enterprise/check-hardened.sh`), Einmal-Worker, Trivy, **Upgrade vom letzten Release** (`deploy/enterprise/check-upgrade.sh`) |
| `ci.yml` / `codeql`, `secrets` | CodeQL und Geheimnis-Scan |
| `nightly.yml` | täglich und manuell: Tests dreimal in zufälliger Reihenfolge (`--sequence.shuffle`), Artefakt `nightly-stability` mit `summary.md` (Liste instabiler Tests); Lasttest-Platzhalter, läuft erst, wenn `scripts/load-test.mjs` existiert |
| `real-services.yml` | nachts und manuell, **nur wenn** die Repository-Variable `RUN_REAL_SERVICE_TESTS` auf `true` steht (sonst „skipped“); führt `*.real.test.ts` gegen echte Dienste aus, nie bei `pull_request`; Artefakt `real-services-result` |
| `nightly.yml` | täglich und manuell: Tests dreimal in zufälliger Reihenfolge (`--sequence.shuffle`), Artefakt `nightly-stability` mit `summary.md` (Liste instabiler Tests); Lasttest `pnpm load:test` mit Artefakt `nightly-load` (Messbericht, Warnungen statt Fehlschlag; lokal: `make load`, siehe [Betrieb](docs/betrieb.md#lasttest)) |
| `alpha.yml` | Kandidat mit SBOM und Herkunftsnachweis (manuell) |
| `release.yml` | nur beim Push eines Tags `v*.*.*`: Prüfungen, Images bauen und scannen, Entwurf; Veröffentlichung nur mit `RELEASE_PUBLISH=true`, siehe [Release-Prozess](docs/release.md) |

**Tests mit echten Diensten (`*.real.test.ts`):** Sie brauchen ein angemeldetes oder per Schlüssel zugängliches `claude` und kosten wenige Cent; ohne Schalter werden sie übersprungen. Lokal: `RUNLANE_REAL_CLAUDE=1 pnpm exec vitest run real` (der alte Name `WERKBANK_REAL_CLAUDE` gilt als veralteter Alias). Weitere echte Dienste folgen dem Muster `RUNLANE_REAL_<DIENST>=1`. Gelesen wird nur über `readEnv`. Tests geben keine Schlüssel aus. In GitHub richtet der Maintainer den nächtlichen Lauf ein: Repository-Variablen `RUN_REAL_SERVICE_TESTS=true` und `RUNLANE_CLAUDE_CLI_VERSION` (Version der `claude`-CLI), Geheimnis `RUNLANE_TEST_ANTHROPIC_KEY` (Testkonto mit Ausgabenlimit, nie ein Produktivschlüssel).

**Lizenzen:** erlaubt sind MIT, MIT-0, Apache-2.0, BSD-2/3-Clause, ISC, 0BSD, CC0-1.0, Unlicense, BlueOak-1.0.0 und Python-2.0 für Laufzeit-Abhängigkeiten; (A/L)GPL und ähnliche sind verboten. Ausnahmen (z. B. MPL-2.0) stehen mit Begründung in `scripts/license-exceptions.json`.

**Upgrade-Test:** `UPGRADE_FROM_REF` (Repository-Variable oder Umgebung) nennt Tag oder Commit des Ausgangs-Releases; leer heißt: neuester `v*`-Tag, sonst der Alpha-1-Commit. Lokal: `UPGRADE_FROM_REF=v0.1.0-alpha.1 RUNLANE_SERVER_IMAGE=runlane:local deploy/enterprise/check-upgrade.sh`. Nach jedem Release prüfen, dass der Seed-Schritt des Skripts noch zur API des Ausgangs-Releases passt.

Die Browser-Tests verwenden eine eigene Instanz auf Port 4318 und leeren beim Start `data/e2e` und `data/e2e-projects`. Bewahre dort keine eigenen Daten auf.

## Neue Routen und Rechte

Jede neue Server-Route muss in `apps/server/src/auth/access.ts` klassifiziert werden: in eine der Listen für Projektrollen (lesen, entwickeln, leiten, prüfen), mit `config: { ownerOnly: true }` bzw. `{ sessionOnly: true }`, oder als ausdrücklich öffentlich bzw. nur für Besitzer und globale Tokens in `apps/server/src/route-matrix.test.ts` mit Begründung. Ohne Eintrag schlägt `route-matrix.test.ts` fehl, und die Route bleibt für projektgebundene Konten gesperrt. Der Test prüft außerdem für jede Rolle, ob die Antwort zur Klassifizierung passt.

Für vertrauliche Meldungen gilt [SECURITY.md](SECURITY.md).
