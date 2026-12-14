# CLI-Executor-Vorlagen

Ein CLI-Agent wird durch eine JSON-Datei beschrieben, ohne Code. Mitgeliefert: `gemini-cli.json`, `codex-cli.json`,
`opencode.json`. Eigene Vorlagen liegen unter `<Datenverzeichnis>/executors/*.json` (Server: `WERKBANK_DATA`, Runner:
`--data`); sie werden beim Start gelesen. Gleiche `id` wie eine mitgelieferte Vorlage ersetzt diese; `claude-code`,
`agent-sdk`, `cloud-github` und `fake` sind vergeben. Ungültige Dateien werden mit Meldung im Log übersprungen.

**Achtung:** Eine Vorlage startet ein beliebiges Programm mit den Rechten des Runners. Nur selbst geschriebene oder
geprüfte Dateien ablegen.

## Beispiel

```json
{
  "id": "mein-agent",
  "label": "Mein Agent",
  "command": "mein-agent",
  "args": ["run", "--json", "{{model_args}}"],
  "model_args": ["--model", "{{model}}"],
  "output": "jsonl",
  "rules": [{ "emit": "message", "when": { "type": "answer" }, "text": "text" }]
}
```

Vollständiges Schema mit allen Feldern: `template.ts`.

| Feld | Bedeutung |
|---|---|
| `opt_in` | `{ "env": "WERKBANK_…" }`: Läufe starten nur, wenn diese Variable des Runners `1` ist |
| `command`, `args` | Programm und Argumente; eine verschachtelte Liste entfällt, wenn ein Platzhalter darin leer ist |
| `model_args`, `resume_args` | eingesetzt bei `{{model_args}}` bzw. `{{resume_args}}`, nur mit Modell bzw. Sitzung |
| `prompt` | `stdin` (Standard) oder `arg` (dann `{{prompt}}` in `args`; in der Prozessliste sichtbar) |
| Platzhalter | `{{prompt}}`, `{{workdir}}`, `{{git_dir}}`, `{{git_common_dir}}` |
| `output`, `rules` | `text` (jede Zeile eine Nachricht) oder `jsonl` mit Regeln (`session`, `message`, `tool_call`, `tool_result`, `tool`, `usage`, `error`, `done`); Pfade mit Punkt, `a\|b` = erster vorhandene, `a+b` = verbunden |
| `require_done`, `exit_reasons` | Erfolg nur mit `done`-Zeile; Namen für Exit-Codes |
| `mcp` | `false` oder `format`: `config-file` (eigene Argumente mit `{{mcp_config}}`, dazu `{{mcp_args}}`), `settings-file`, `opencode-env`, `codex-args` |
| `auth`, `models`, `version_args` | Erkennung von Anmeldung, Modellliste und Version |
| `sources`, `unverified` | Herkunft der Flags und was nicht belegt ist |

## Stand der Prüfung (12.12.2026)

Flags aus `--help` der in `sources` genannten Versionen (nicht global installiert). Ausgabeformate, Resume und
MCP (stdio) wurden mit den echten CLIs gegen ein lokales Fake-Modell aufgezeichnet (`fixtures/`), **nicht** gegen die
echten Anbieter. Was offen ist, steht je Vorlage unter `unverified`.

## Rechte der Agents

- Gemini läuft mit `--approval-mode yolo` (sonst sind Shell-Befehle kopflos gesperrt), also ohne Sandbox. Deshalb
  nur mit ausdrücklichem Opt-in: Server bzw. Runner mit `WERKBANK_GEMINI_YOLO=1` starten (`opt_in` der Vorlage). Mit
  MCP-Werkzeugen gilt der Arbeitsordner als vertrauenswürdig; Einstellungen aus dem Repo werden dann geladen.
- Codex läuft in seiner Sandbox `workspace-write` (kein Netz für Befehle des Agents); zusätzlich beschreibbar sind nur
  die Git-Ordner, die ein Commit braucht (nicht `hooks`/`config`).
- opencode läuft ohne `--auto`.
