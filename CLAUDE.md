# Runlane

Selbst gehostetes Kanban-Board, dessen Karten KI-Agenten ausführen. Das Repository ist **öffentlich**. Stand: Alpha 3.
Entscheidungen: `DECISIONS.md`. Einen internen Arbeitsplan gibt es nur lokal unter `docs/intern/`; er wird nie committet.

## Befehle

Node ≥ 22.18, pnpm in der Version aus `package.json`.

| Befehl | Zweck |
|---|---|
| `pnpm install --frozen-lockfile` | Abhängigkeiten |
| `make typecheck` / `make test` / `make lint` / `make build` | Prüfungen (laufen unter `flock`) |
| `make e2e` | Playwright (Port 4318, leert `data/e2e`) |
| `make e2e-parallel` | Dieselben Browsertests in drei Teilen gleichzeitig |
| `make hooks` | Prüfung der Commit-Adressen vor jedem Push einschalten |

Vor jedem PR: typecheck, test, lint, build grün; bei Oberflächenänderungen zusätzlich `make e2e`.
Volle Testläufe und Builds nie parallel starten.

## Öffentliches Repository: Pflichten

- Keine Geheimnisse, Schlüssel, Tokens, privaten URLs, Hostnamen, Benutzerpfade oder personenbezogenen Daten in Code, Tests, Doku, Logs, Screenshots, Commits oder PR-Texten. Beispiele sind erfunden.
- Commit-Identität: GitHub-`noreply`-Adresse, keine private E-Mail-Adresse (`scripts/check-commit-emails.mjs` prüft das im Hook und in der CI). Kein Force-Push, keine Historie umschreiben.
- Sicherheitsrelevante Korrekturen: Commit- und PR-Text nennen die Wirkung knapp, aber keine Ausnutzungsanleitung und keine Liste weiterer offener Schwächen. Meldungen von außen laufen über SECURITY.md.
- Neue Abhängigkeiten nur mit Begründung im PR, Lizenz MIT/Apache-2.0/BSD/ISC, exakt gepinnt, keine Install-Skripte, `pnpm audit --prod` ohne Befund.

## Enterprise-Standard für jeden Code (Definition of Done)

1. **Fail-closed.** Neue Routen, Rollen, Tokens und Funktionen sind standardmäßig verboten, bis sie ausdrücklich klassifiziert sind (`apps/server/src/auth/access.ts`). Jede neue Route bekommt einen Eintrag und mindestens einen Negativtest (falsche Rolle, fremdes Projekt, abgelaufenes Token).
2. **Eingaben validieren.** Zod-Schema mit Längen- und Mengengrenzen an jeder Grenze (HTTP, WebSocket, Runner-Protokoll, Plugin, Webhook, Umgebungsvariablen). Unbekannte Felder ablehnen.
3. **Jeder externe Aufruf hat Timeout, Größenlimit und definierte Fehlerklasse.** Wiederholungen nur idempotent, mit Backoff und Jitter, mit Obergrenze.
4. **Fehler** über `AppError(status, '<bereich>.<name>', 'Text')` mit Übersetzung in `apps/web/src/i18n/de` und `en`. Keine Stacktraces oder internen Pfade an Clients.
5. **Protokollierung** nur strukturiert über den Server-Logger, keine `console.*`. Geheimnisse, Tokens, Passwörter, Projekttexte und E-Mail-Adressen nie in Logs, Metriken oder Audit-Detailfeldern (Schwärzung nutzen). Sicherheitsrelevante Aktionen schreiben einen Audit-Eintrag.
6. **Datenbank:** Migrationen nur additiv und vorwärts, mit Test, dass der Stand des letzten Releases hochmigriert. Neue Tabellen mit Fremdschlüsseln, Indizes für jede Abfrage-Spalte, Aufbewahrung bedacht. Listen-Endpunkte filtern und paginieren in SQL, nie im Speicher.
7. **Nebenläufigkeit und Neustart:** Zustand, der einen Neustart überleben muss, liegt in der Datenbank. Jede Operation ist wiederholbar oder idempotent. Ressourcen (Prozesse, Dateien, Container) haben einen Aufräumpfad auch nach Absturz.
8. **Oberfläche:** Texte über i18n (de + en, Paritätstest), Tastatur und Screenreader bedienbar, Lade-/Leer-/Fehlerzustand, Rechte aus dem Server (nie nur ausgeblendet), Standard bei fehlenden Rechten ist „nicht erlaubt“.
9. **Tests:** Unit-Tests für Logik, Server-Tests mit `createTestApp`, Browser-Test für neue Abläufe. Keine festen Wartezeiten, keine echten Dienste oder Tokens. Fehler- und Grenzfälle gehören dazu.
10. **Doku und Änderungsprotokoll:** deutsche und englische Doku (`docs/`, `docs/en/`), `CHANGELOG.md`, bei Betriebsänderungen `docs/upgrade.md` und `docs/betrieb.md`. Neue Umgebungsvariablen mit Name, Standard, Bereich und Wirkung dokumentieren.
11. **Code-Stil:** TypeScript strikt, kein `any`, kein `@ts-ignore`, keine `enum`s, `import type` für Typen, relative Importe mit `.ts`. Kommentare englisch, Nutzertexte deutsch über i18n. Neue Funktion = neue Datei, zentrale Listen nur wo dokumentiert.

## Regeln für bauende Agenten

1. Vor jeder Arbeit `git fetch`, eigener Worktree von `origin/main`, Branch `<paket-id>-<kurzname>`. Nie in einem fremden Worktree arbeiten.
2. Nur die Dateien des eigenen Arbeitspakets ändern. `packages/shared`, `packages/db/drizzle/**` und `apps/server/src/runs/service.ts` ändert immer nur ein Paket gleichzeitig.
3. Abnahmekriterien des Auftrags sind verbindlich. Abweichungen mit Eintrag in `DECISIONS.md` (Format `E-xx`).
4. CLI-Flags und API-Felder nie aus dem Gedächtnis: `--help` oder offizielle Dokumentation, Quelle im Kommentar.
5. PR je Arbeitspaket, Titel `<Paket-ID>: <Titel>`, Beschreibung mit Änderung, Tests, offenen Punkten. Kein Merge durch den Bauenden. Kein Push ohne ausdrückliche Freigabe der Projektleitung.
6. Unklarheiten: einfachste vernünftige Lösung, in `DECISIONS.md` festhalten, weiterbauen.
