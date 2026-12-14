# Claude und andere Agents

## Claude Code mit deinem Abo

Auf dem Rechner des Runners Claude Code installieren und anmelden:

```bash
claude auth login
claude auth status
```

Runlane startet das unveränderte `claude` dort und **speichert keine Zugangsdaten von claude.ai**. Abo-Token werden als Verbindung abgelehnt.

## API-Schlüssel

Unter [Einstellungen](/settings) → „Verbindungen“ den Typ „Anthropic (API-Schlüssel)“ anlegen. Der Schlüssel aus der Claude Console geht nur an Läufe des **eingebauten** Runners. Ein entfernter Runner benutzt seine eigene Anmeldung bzw. die Variable `ANTHROPIC_API_KEY` seiner Umgebung (beim Dienst in `~/.config/werkbank-runner/env`). Mit API-Schlüssel wird nach Verbrauch abgerechnet.

Läufe mit API-Schlüssel, auch mit `agent-sdk`, wurden noch nicht gegen die echte Schnittstelle geprüft.

## Wer führt eine Karte aus?

Unter „Agent-Einstellungen“ der Karte stehen Ausführer, Modell, Freigabestufe, Werkzeuge, Runner, Höchstlaufzeit (Standard 60 Minuten) und Kostengrenze (Standard 5 USD).

| Ausführer | Wofür |
|---|---|
| `claude-code` | Standard für Code-Karten und überall, wo nichts anderes möglich ist |
| `agent-sdk` | Standard für Aktionen und Recherche ohne Repository, sobald ein API-Schlüssel hinterlegt ist; nur eingebauter Runner |
| `gemini-cli`, `codex-cli`, `opencode` | andere CLIs über Vorlagen; noch nicht gegen die echten Anbieter geprüft. `gemini-cli` nur mit `WERKBANK_GEMINI_YOLO=1` auf dem Runner (ohne Sandbox) |
| `cloud-github` | Lauf in GitHub Actions, siehe `docs/cloud.md`; noch nie gegen GitHub ausgeführt |

Beim Modell „auto“ wählt eine Regeltabelle unter [Einstellungen](/settings) anhand von Kartentyp, Label und Textlänge.

Ohne Kostenangabe (Gemini, Codex, sichtbare Läufe im Terminal) greifen Kosten- und Tagesbudget nicht.

## Karten ohne Code

Karten vom Typ „Aktion“ bekommen keine Datei- und Shell-Werkzeuge, „Recherche“ ohne Repository nur die Websuche. Sie brauchen kein Repository. Außer bei Stufe `none` legt der Agent zuerst einen Plan zur [Freigabe](/help/freigaben) vor.

Aktion ist nur für Wirkung nach außen (Mail, Termin), Recherche nur für reine Recherche. Alles, was Dateien, Tests oder Befehle braucht, ist eine Code-Karte.

## Wann gilt eine Karte als erledigt?

Der Agent meldet am Ende ausdrücklich, ob er die Aufgabe erledigt hat. Hat er sie nicht erledigt, gilt der Lauf als fehlgeschlagen, ein Kommentar nennt, was fehlt, und die Karte geht nach „blockiert“ bzw. „Wartet auf dich“. Es entsteht kein Pull Request; angefangene Arbeit bleibt auf dem Branch des Runners. Eine Aktion oder Recherche ohne diese Meldung wartet auf deine Prüfung, statt nach „Erledigt“ zu wandern.

## Projektregeln

`CLAUDE.md` (sonst `AGENTS.md`) aus der obersten Ebene des Repositorys wird mitgegeben. Nutzereinstellungen, Hooks und `.mcp.json` des Repositorys werden **nicht** geladen.

Melde dich als derselbe Betriebssystembenutzer an, der den Runner startet. Prüfe den Ausführer unter [Agenten](/agents) und die Diagnose unter [System](/system). Für OpenAI und die Anmeldung mit ChatGPT gibt es eine eigene [Codex-Anleitung](/help/codex).
