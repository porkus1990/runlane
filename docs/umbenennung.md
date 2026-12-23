# Umbenennung und Übergang (Werkbank → Runlane)

[English](en/rename.md) · [Aktualisieren](upgrade.md#umbenennung-werkbank--runlane)

Das Projekt hieß früher „Werkbank“. Überall, wo ein Name nur im Code oder in der Oberfläche stand, heißt es jetzt
Runlane. Überall, wo ein alter Name in **vorhandenen Daten, Cookies, Tokens, Manifesten, Umgebungsvariablen oder
Dateien** steckt, gilt: der **neue Name wird erzeugt und dokumentiert, der alte wird weiter akzeptiert**. Vor dem
Update braucht nur eine Compose-Installation Handarbeit ([unten](#bestehende-compose-installation)); Hinweise zu den
einzelnen Schritten stehen unter [Aktualisieren](upgrade.md#umbenennung-werkbank--runlane).

Die Alias-Frist beträgt **mindestens zwei Nebenversionen** (DECISIONS E-01, E-32). Ein alter Name wird frühestens mit
0.3.0 entfernt und vorher im Änderungsprotokoll angekündigt.

## Was sich ändert

| Bereich | Neu (wird erzeugt) | Alt (wird weiter akzeptiert) |
|---|---|---|
| Umgebungsvariablen | `RUNLANE_<NAME>` | `WERKBANK_<NAME>` (Warnung beim Start, einmal je Name; der neue Name gewinnt) |
| Workspace-Pakete (nur Entwicklung) | `@runlane/*`, Root-Paket `runlane` | – |
| Sitzungs-Cookie ohne HTTPS | `runlane_session` | `werkbank_session` (lesen; beim Abmelden werden alle Namen gelöscht) |
| Sitzungs-Cookie mit HTTPS | `__Host-runlane_session` | `runlane_session`, `werkbank_session` (lesen) |
| API-Token | `rl_…` | `wb_…` (nur der Hash ist gespeichert, das Präfix wird bei der Prüfung nicht ausgewertet) |
| Worker-Token | `rlw_…` | `wbw_…` |
| Lauf-Token | `rlr_<Lauf>.…` | `wbr_<Lauf>.…` |
| Schwärzung in Logs und Ereignissen | beide Präfixe | beide Präfixe |
| Umgebung der Agenten | `RUNLANE_*` und `WERKBANK_*` werden nie weitergegeben | – |
| Git-Zugangsdaten eines Laufs (Server → Runner) | `RUNLANE_GIT_TOKEN`, `RUNLANE_GIT_BASE_URL` | `WERKBANK_GIT_TOKEN`, `WERKBANK_GIT_BASE_URL` (der Server sendet beide, der Runner liest den neuen zuerst) |
| Einschränkungen eines Laufs (Server → Runner) | `runlane_restrict`, `runlane_new_project` | `werkbank_restrict`, `werkbank_new_project` (beide werden gesendet und gelesen) |
| Karte „nur lesend“ (Import) | Feld `runlane_read_only` | `werkbank_read_only` bei bereits importierten Karten |
| Hook-Variablen für neue Projekte | `RUNLANE_PROJECT_NAME`, `RUNLANE_PROJECT_PATH`, `RUNLANE_REPO_URL` | `WERKBANK_PROJECT_*`, `WERKBANK_REPO_URL` (werden weiter gesetzt) |
| Plugin-Manifest (Datei) | `runlane.plugin.json` | `werkbank.plugin.json` (der Plugin-Host warnt; die neue Datei hat Vorrang) |
| Plugin-Manifest (Feld) | `"runlane": ">=1.0 <2"` | `"werkbank": ">=1.0 <2"` |
| Plugin-Oberfläche | `window.runlane`, Nachrichtenfeld `runlane` | `window.werkbank` (Alias auf dasselbe Objekt), Nachrichtenfeld `werkbank` |
| Datenbankdatei im Datenordner | `runlane.db` (neuer Ordner) | `werkbank.db` (vorhandene Datei wird unverändert weiterverwendet; liegen beide da, bricht der Start mit einer Meldung ab) |
| Sicherungen | `runlane.db` im Sicherungsordner | Sicherungen mit `werkbank.db` lassen sich wiederherstellen |
| Browser-Einstellungen | `runlane.language`, `runlane.onboarding.mode.*`, `runlane.favorites.*` | `werkbank.*` (werden gelesen, beim Speichern gilt der neue Schlüssel) |
| Runner: Datenordner | `~/.runlane-runner` | `~/.werkbank-runner`, solange nur dieser Ordner existiert |
| Runner: Konfiguration, Dienst | `~/.config/runlane-runner/`, `runlane-runner.service` | solange `~/.config/runlane-runner/` fehlt, kopiert `runner install` Token, `env`, `server` und die Kopplungsdateien einmalig und entfernt den alten Dienst |
| Runner: Windows | Aufgabe `Runlane-Runner`, `%LOCALAPPDATA%\runlane-runner` | `install-runner.ps1` richtet ein eigenes Konto mit der Aufgabe `RunlaneIsolatedRunner` ein, koppelt neu und entfernt danach die Aufgaben `Werkbank-Runner` und `Runlane-Runner` des angemeldeten Benutzers |
| Runner: Hook-Datei | `~/.config/runlane/hooks.json` | `~/.config/werkbank/hooks.json`, solange nur diese existiert |
| Runner-Programm (Release-Datei) | `runlane-runner.mjs`, Befehl `runlane` | Solo-Pakete enthalten zusätzlich `werkbank-runner.mjs`, damit der Updater älterer Installationen das Paket annimmt |
| Compose | Dienst und Image `runlane`, Projekt `runlane` | Volumes behalten ihre Namen (`werkbank_data`, `werkbank_caddy_data`, `werkbank_caddy_config`), damit nichts verwaist |
| Cloud-Ausführung (GitHub Actions) | `.github/workflows/runlane.yml`, Marker `RUNLANE_RESULT`, Branches `runlane/…` | `werkbank.yml` im Repository läuft weiter (Branches `werkbank/…`, Marker `WERKBANK_RESULT`) |
| Branch-Präfix neuer Karten | `runlane/…` | vorhandene Karten behalten ihren Branch |
| `User-Agent` ausgehender Anfragen | `runlane` | – |
| Download-Name der Diagnose | `runlane-diagnostics.json` | – |

## Bestehende Compose-Installation

Gilt für eine Installation mit eigener `docker-compose.override.yml` (Dienst `werkbank`, `./data:/data`) und
`werkbank.db` im Datenordner.

1. Sicherung anlegen ([Betrieb](betrieb.md)), dann den alten Stand beenden, damit der Port frei ist und nie zwei Server
   auf denselben Daten arbeiten: `docker compose -p werkbank down` (ohne `-v`).
2. Neuen Stand holen. In der Override-Datei den Dienst `werkbank:` in `runlane:` umbenennen; `./data:/data` bleibt und
   ersetzt weiterhin das benannte Volume. Ein gesetztes `image: werkbank:local` wird `runlane:local`. Ohne diese
   Änderung bricht Compose mit `has neither an image nor a build context` ab.

   Die Schritte 2 und 3 erledigt ein Skript (braucht Node): `node scripts/migrate-compose-override.mjs` zeigt die
   betroffenen Zeilen, ohne etwas zu schreiben (und ohne Werte auszugeben); mit `--write` ändert es die Datei und legt
   vorher eine Kopie `docker-compose.override.yml.bak` an. Dienstname, `image: werkbank:local`, Verweise in
   `depends_on` und `WERKBANK_*`-Variablen des Dienstes werden umgestellt, alles andere bleibt unverändert.
3. Unter `environment` in der Override-Datei `WERKBANK_<NAME>` in `RUNLANE_<NAME>` umbenennen: Die mitgelieferte Datei
   setzt `RUNLANE_EMBEDDED_RUNNER`, `RUNLANE_BACKUP` und `RUNLANE_PUBLIC_URL` mit Vorgaben, und der neue Name gewinnt.
   Eine `.env` mit alten Namen wirkt weiter.
4. `docker compose config` prüfen, dann `docker compose up -d --build`. `./data/werkbank.db` wird unverändert
   weiterverwendet; nicht umbenennen und keine `runlane.db` daneben legen.

Der Container hat jetzt ein schreibgeschütztes Wurzeldateisystem (beschreibbar sind `/data`, `/tmp`, `/home/node`) und
Ressourcengrenzen (`RUNLANE_SERVER_MEM_LIMIT`, `_CPUS`, `_PIDS_LIMIT`); `./data` muss für UID 1000 beschreibbar sein.
Der eingebaute Runner ist ohne `RUNLANE_EMBEDDED_RUNNER=1` aus.

## Was bewusst unverändert bleibt

Diese Namen sind Teil des Protokolls zwischen Server, Runner und Agent oder ein Bestandteil gespeicherter
Prüfsummen. Eine Umbenennung würde laufende Läufe, ältere Runner oder offene Freigaben unbrauchbar machen. Sie
ändern sich frühestens mit einer neuen Protokollversion (DECISIONS E-32).

| Name | Warum |
|---|---|
| MCP-Server `werkbank` und `werkbank-plugins`, Werkzeugnamen `mcp__werkbank__*` | Der Runner erkennt daran Rückfragen und Freigaben; ein älterer Runner kennt nur diese Namen. |
| `werkbank-token:` in Plugin-Konfigurationen | Platzhalter, den das Gateway im Runner einlöst. |
| Namensraum `werkbank` in der Prüfsumme einer Freigabe | Offene Freigaben würden sonst ungültig. |

Die vollständige Liste aller Stellen, die noch „werkbank“ enthalten, steht in [Rename and transition](en/rename.md#remaining-occurrences).

## Rechtliches

Die MIT-Lizenz nennt „Werkbank Contributors“ als Inhaber des Urheberrechts. Dieser Text wurde nicht verändert, weil er
ein Rechtstext ist; eine Anpassung ist eine Entscheidung der Inhaber.
