# Runner

Ein Runner führt die Läufe aus. Der **eingebaute** läuft im Server. Ein **entfernter** Runner verbindet sich von sich aus mit dem Server, der Server muss deinen Rechner nicht erreichen. Er braucht `git`, die Agent-CLI (z. B. `claude`, angemeldet) und Node ab 22.18.

## Einen Rechner anbinden

1. Unter [Einstellungen](/settings) → „Runner“ einen Namen eingeben und „Token erzeugen“. Das Token wird nur einmal angezeigt; je Runner ein eigenes.
2. Im Repository der Runlane das Programm bauen: `pnpm --filter @werkbank/runner build`. Die Datei `apps/runner/dist/werkbank-runner.mjs` auf den Zielrechner kopieren.
3. Dort installieren (Linux oder WSL):

```bash
node werkbank-runner.mjs runner install --server https://werkbank.example.org
```

Das Token wird abgefragt oder kommt aus `WERKBANK_RUNNER_TOKEN`. Es liegt danach in `~/.config/werkbank-runner/token` (nur für dich lesbar), der Dienst heißt `werkbank-runner`:

```bash
systemctl --user status werkbank-runner
journalctl --user -u werkbank-runner -f
loginctl enable-linger
```

Der Dienst merkt sich `PATH` und `node` der Installation. Nach einem Wechsel der Node-Version oder neuen Werkzeugen `install` erneut ausführen. Unter WSL muss systemd aktiv sein.

Optionen: `--max-parallel` (Standard 2), `--resource name=n`, `--label name`, `--data ordner` (Standard `~/.werkbank-runner`).

## Windows ohne WSL

`deploy/windows/install-runner.ps1` richtet eine Aufgabe bei der Anmeldung ein. **Noch nie auf Windows ausgeführt**, auch Läufe mit `claude` sind dort ungetestet. Nimm WSL.

## Im Terminal zusehen

Mit `runner --display herdr` oder `--display tmux` läuft Claude Code sichtbar in herdr bzw. tmux. Beim installierten Dienst und beim eingebauten Runner setzt du dafür die Variable `WERKBANK_DISPLAY` (Dienst: `~/.config/werkbank-runner/env`). Beim ersten sichtbaren Lauf je Repository fragt Claude Code nach Vertrauen: der Lauf wartet, bis du im Terminal zustimmst. Sichtbare Läufe melden keine Kosten.

### Im Browser (Web-Terminal)

Mit `web-terminal` statt `herdr` erscheint der Bildschirm in der Lauf-Ansicht. „Übernehmen“ erlaubt eine Textzeile und die Tasten ↑, ↓, Eingabetaste und Esc; der Lauf bleibt dann offen, bis du „Zurückgeben“ drückst. Den Vertrauens-Dialog bestätigst du dort mit ↓ und Eingabetaste. Der Runner braucht dafür das Paket `@lydell/node-pty`, beim installierten Programm so:

```bash
cd ~/.local/share/werkbank-runner && npm install @lydell/node-pty@1.2.0-beta.18
```

Ohne das Paket läuft der Lauf ohne Terminal und sagt das im Protokoll. Unter Windows, macOS und im Docker-Image ungetestet.

## Veraltet

Ist ein Runner älter als der Server, steht das in der Runner-Liste. Neu bauen und `install` wiederholen; das Token bleibt.

## Lokale Ordner und neue Projekte

- `WERKBANK_PROJECTS_ROOT`: Ordner, dessen Git-Repositories der [Import](/help/import) findet.
- `WERKBANK_WORKTREE_DAYS`: nach so vielen Tagen ohne Lauf wird ein Worktree gelöscht, offene Änderungen bleiben als Commit im Branch (Standard 14, `0` = nie).
- `~/.config/werkbank/hooks.json`: wohin neue Projekte geklont werden und was danach läuft.

Für Codex siehe [ChatGPT-Anmeldung](/help/codex). Prüfe unter [Agenten](/agents) oder [System](/system), ob der Runner online ist und den gewünschten Ausführer meldet. Zum Deaktivieren stoppe den Dienst und widerrufe das Token unter Einstellungen.
