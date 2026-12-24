# Runner

Ein Runner führt die Läufe aus. Der **eingebaute** läuft im Server. Ein **entfernter** Runner verbindet sich von sich aus mit dem Server, der Server muss deinen Rechner nicht erreichen. Er braucht `git`, die Agent-CLI (z. B. `claude`, angemeldet) und Node ab 22.18.

## Einen Rechner anbinden

1. Lade unter [Einstellungen](/settings) im Abschnitt „Runner“ das Paket zur Serverversion und bei Bedarf die Einrichtung des Linux-Runner-Kontos herunter.
2. Richte auf dem Zielrechner das getrennte Dienstkonto ein. Auf demselben Rechner wie der Server rufst du `sudo bash runner-account.sh /pfad/zu/serverdaten` mit dem tatsächlichen Server-Datenverzeichnis auf. Ergänze separate Schlüssel-, Sicherungs- und private Projektordner. Installiere Git und die Agenten-CLI für das Runner-Konto.
3. Kopiere das Runner-Paket auf den Zielrechner und starte die Installation im Terminal des Runner-Kontos (Linux oder WSL mit systemd):

```bash
node runlane-runner.mjs runner install --server https://runlane.example.org
systemctl --user status runlane-runner
```

Gib den Gerätecode aus dem Terminal in den Runner-Einstellungen ein. Prüfe Gerät und Projekt und bestätige die Kopplung vor Ablauf der fünf Minuten. Der Installer speichert den Zugang im geschützten Verzeichnis `~/.config/runlane-runner/credential` des Runner-Kontos. Für erneutes Koppeln verwende `runner install --re-pair`. Zum Trennen verwende `runner unpair` oder widerrufe den Zugang in den Runner-Einstellungen.

Für den manuellen Zugang zeigt der Browser das Token einmalig an. Verwende `runner install --manual-token` und füge es ausschließlich in die verdeckte Eingabe im Terminal ein. Ältere Installer fragen das Token ohne diesen Schalter ab.

Der Dienst merkt sich `PATH` und `node` der Installation. Nach einem Wechsel der Node-Version oder neuen Werkzeugen `install` erneut ausführen. Optionen sind `--max-parallel`, `--resource name=n`, `--label name` und `--data ordner` (Standard `~/.runlane-runner`).

## Windows ohne WSL

`deploy/windows/install-runner.ps1` richtet eine Aufgabe bei der Anmeldung ein. **Noch nie auf Windows ausgeführt**, auch Läufe mit `claude` sind dort ungetestet. Nimm WSL.

## Im Terminal zusehen

Mit `runner --display herdr` oder `--display tmux` läuft Claude Code sichtbar in herdr bzw. tmux. Beim installierten Dienst und beim eingebauten Runner setzt du dafür die Variable `RUNLANE_DISPLAY` (Dienst: `~/.config/runlane-runner/env`). Beim ersten sichtbaren Lauf je Repository fragt Claude Code nach Vertrauen: der Lauf wartet, bis du im Terminal zustimmst. Sichtbare Läufe melden keine Kosten.

### Im Browser (Web-Terminal)

Mit `web-terminal` statt `herdr` erscheint der Bildschirm in der Lauf-Ansicht. „Übernehmen“ erlaubt eine Textzeile und die Tasten ↑, ↓, Eingabetaste und Esc; der Lauf bleibt dann offen, bis du „Zurückgeben“ drückst. Den Vertrauens-Dialog bestätigst du dort mit ↓ und Eingabetaste. Der Runner braucht dafür das Paket `@lydell/node-pty`, beim installierten Programm so:

```bash
cd ~/.local/share/runlane-runner && npm install @lydell/node-pty@1.2.0-beta.18
```

Ohne das Paket läuft der Lauf ohne Terminal und sagt das im Protokoll. Unter Windows, macOS und im Docker-Image ungetestet.

## Verbindung verloren

Verliert der Server die Verbindung zu einem Runner, bricht er dessen Läufe nicht sofort ab: Die Karte bekommt einen Hinweis und der Lauf wartet. Erst nach `RUNLANE_RUNNER_GRACE_MIN` (Standard 30 Minuten) gilt er als verloren. Meldet derselbe Runner später doch noch Erfolg, wird das übernommen, solange es keinen Folgelauf gibt.

## Veraltet

Ist ein Runner älter als der Server, steht das in der Runner-Liste. Lade die passende Version herunter und wiederhole `install`.

## Lokale Ordner und neue Projekte

Läuft der Runner im Server, prüft Runlane den Ordner beim Speichern und warnt, wenn er fehlt oder kein Git-Repository ist; speichern kannst du trotzdem. Findet ein Lauf den Ordner nicht, wird er nicht automatisch wiederholt.

- `RUNLANE_PROJECTS_ROOT`: Ordner, dessen Git-Repositories der [Import](/help/import) findet.
- `RUNLANE_WORKTREE_DAYS`: nach so vielen Tagen ohne Lauf wird ein Worktree gelöscht, offene Änderungen bleiben als Commit im Branch (Standard 14, `0` = nie).
- `~/.config/runlane/hooks.json`: wohin neue Projekte geklont werden und was danach läuft.

Für Codex siehe [ChatGPT-Anmeldung](/help/codex). Prüfe unter [Agenten](/agents) oder [System](/system), ob der Runner online ist und den gewünschten Ausführer meldet. Zum Deaktivieren stoppe den Dienst und widerrufe das Token unter Einstellungen.
