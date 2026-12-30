# Claude und andere Agents

## Claude Code mit deinem Abo

Auf dem Rechner des Runners Claude Code installieren und anmelden:

```bash
claude auth login
claude auth status
```

Runlane startet das unveränderte `claude` dort und **speichert keine Zugangsdaten von claude.ai**. Abo-Token werden als Verbindung abgelehnt.

## API-Schlüssel

Unter [Einstellungen](/settings) → „Verbindungen“ den Typ „Anthropic (API-Schlüssel)“ anlegen. Der Schlüssel aus der Claude Console geht nur an Läufe des **eingebauten** Runners. Ein entfernter Runner benutzt seine eigene Anmeldung bzw. die Variable `ANTHROPIC_API_KEY` seiner Umgebung (beim Dienst in `~/.config/runlane-runner/env`). Mit API-Schlüssel wird nach Verbrauch abgerechnet.

Läufe mit API-Schlüssel, auch mit `agent-sdk`, wurden noch nicht gegen die echte Schnittstelle geprüft.

## Wer führt eine Karte aus?

Unter „Agent-Einstellungen“ der Karte stehen Ausführer, Modell, Freigabestufe, Werkzeuge, Runner, Höchstlaufzeit (Standard 60 Minuten) und Kostengrenze (Standard 5 USD).

| Ausführer | Wofür |
|---|---|
| `claude-code` | Standard für Code-Karten und überall, wo nichts anderes möglich ist |
| `agent-sdk` | Standard für Aktionen und Recherche ohne Repository, sobald ein API-Schlüssel hinterlegt ist; nur eingebauter Runner |
| `gemini-cli`, `codex-cli`, `opencode` | andere CLIs über Vorlagen; noch nicht gegen die echten Anbieter geprüft. `gemini-cli` nur mit `RUNLANE_GEMINI_YOLO=1` auf dem Runner (ohne Sandbox) |
| `cloud-github` | Lauf in GitHub Actions, siehe `docs/cloud.md`; noch nie gegen GitHub ausgeführt |

Beim Modell „auto“ wählt eine Regeltabelle unter [Einstellungen](/settings) anhand von Kartentyp, Label und Textlänge.

Ohne Kostenangabe (Gemini, Codex, sichtbare Läufe im Terminal) greifen Kosten- und Tagesbudget nicht.

## Karten ohne Code

Karten vom Typ „Aktion“ bekommen keine Datei- und Shell-Werkzeuge, „Recherche“ ohne Repository nur die Websuche. Sie brauchen kein Repository. Außer bei Stufe `none` legt der Agent zuerst einen Plan zur [Freigabe](/help/freigaben) vor.

Aktion ist nur für Wirkung nach außen (Mail, Termin), Recherche nur für reine Recherche. Alles, was Dateien, Tests oder Befehle braucht, ist eine Code-Karte.

## Wann gilt eine Karte als erledigt?

Der Agent meldet am Ende ausdrücklich, ob er die Aufgabe erledigt hat. Nach einer Freigabe zählt der freigegebene Plan: Sind alle Schritte ausgeführt, ist der Lauf erfolgreich, auch wenn danach noch etwas für dich bleibt, zum Beispiel Handtests in Folgekarten. Hat er sie nicht erledigt, steht der Lauf gelb auf „Nicht abgeschlossen“, darunter „Das fehlt noch“; ein Kommentar nennt es ebenfalls, und die Karte geht nach „blockiert“ bzw. „Wartet auf dich“. Hat er schon Code geändert, entsteht trotzdem ein Pull Request; er nennt oben, was noch fehlt. Eine Aktion oder Recherche ohne diese Meldung wartet auf deine Prüfung, statt nach „Erledigt“ zu wandern.

## Automatische Nacharbeit, Prüfung, Kriterien

Schlägt nach einem Lauf der Testbefehl fehl, arbeitet der Agent selbst nach: in den Projekteinstellungen 0 bis 5 Runden, Standard 2. Jede Runde ist ein eigener Lauf, kostet Geld bzw. Kontingent und endet, wenn das Budget der Karte, des Projekts oder des Tages nicht reicht. Danach steht „Tests rot“ an der Karte. Eine rote CI des Pull Requests löst nur dann eine Nacharbeit aus, wenn du das in den Projekteinstellungen einschaltest.

Ist für eine Karte die automatische Prüfung gewählt, liest der prüfende Agent (Claude Code) den Code des Laufs, den Diff und die Testausgabe, ohne etwas zu ändern. Seine Befunde stehen als Kommentar an der geprüften Karte. Auf Wunsch (Projekteinstellung) folgt bei schweren Befunden einmal eine Nacharbeit.

Der Agent beantwortet außerdem jedes Akzeptanzkriterium mit erfüllt, nicht erfüllt oder unklar; abgehakt wird nichts von selbst. Kriterien kannst du dir vorschlagen lassen: in der Karte über „Kriterien vorschlagen“. Der Vorschlag erscheint als Kommentar und in der Karte; übernommen wird er nur, wenn du „Vorschlag übernehmen“ wählst.

## Projektregeln

`CLAUDE.md` (sonst `AGENTS.md`) aus der obersten Ebene des Repositorys wird mitgegeben. Nutzereinstellungen, Hooks und `.mcp.json` des Repositorys werden **nicht** geladen.

Melde dich als derselbe Betriebssystembenutzer an, der den Runner startet. Prüfe den Ausführer unter [Agenten](/agents) und die Diagnose unter [System](/system). Für OpenAI und die Anmeldung mit ChatGPT gibt es eine eigene [Codex-Anleitung](/help/codex).
