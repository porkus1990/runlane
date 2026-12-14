# Cloud-Ausführung mit GitHub Actions (`cloud-github`)

Karten mit dem Executor `cloud-github` laufen als GitHub-Actions-Lauf mit der
[Claude-Code-GitHub-Action](https://github.com/anthropics/claude-code-action) im Repository der Karte.

## Kosten

- **GitHub-Actions-Minuten:** bei öffentlichen Repositories mit Standard-Runnern frei, bei privaten nach dem
  Freikontingent des Tarifs kostenpflichtig
  ([Abrechnung](https://docs.github.com/en/billing/concepts/product-billing/github-actions)).
- **Claude:** API-Kosten (`ANTHROPIC_API_KEY`) oder Kontingent des Abos (`CLAUDE_CODE_OAUTH_TOKEN`).
- Je Lauf begrenzen das Zeit- und Kostenlimit der Karte (Standard 60 min, 5 USD) den Workflow. Das Tagesbudget der
  Runlane zählt die gemeldeten Kosten mit, die Actions-Minuten nicht.

## Einrichtung je Repository

1. **Secret bei GitHub anlegen** (Repository → Settings → Secrets and variables → Actions), genau eines:
   `ANTHROPIC_API_KEY` oder `CLAUDE_CODE_OAUTH_TOKEN` (aus `claude setup-token`). Oder im Terminal
   `gh secret set ANTHROPIC_API_KEY`. Runlane sieht und speichert das Geheimnis nicht.
2. **GitHub-Verbindung der Runlane:** Das feingranulare Token braucht zusätzlich zu den üblichen Rechten
   **Actions: Read and write** (starten, abbrechen, Protokoll lesen). Die Verbindungsprüfung testet das nicht.
3. **Workflow-Datei** `apps/server/src/cloud/werkbank.yml` (auch in den Einstellungen zum Kopieren) als
   `.github/workflows/werkbank.yml` auf den Standard-Branch legen.
4. **Branch-Schutz** für den Standard-Branch einrichten (Regel „Require a pull request before merging“). Runlane
   warnt an der Karte, wenn er fehlt.
5. In der Runlane unter Einstellungen → „Cloud-Ausführung“ einschalten, Repository prüfen und an der Karte
   `cloud-github` als Executor eintragen.

Die Claude-GitHub-App ist nicht nötig: Der Workflow gibt der Action das Workflow-Token (`github_token`).

## Ablauf und Sicherheit

- Die harten Sperren des Runners (PLAN 7.5) gelten in der Cloud nicht. Stattdessen: Der Agent arbeitet in einem Job
  mit **nur lesendem** Token; ein zweiter Job ohne Agent-Code pusht die Commits ohne `--force` auf `werkbank/…`.
  Runlane öffnet den Pull Request mit ihrem eigenen Token. Gemergt wird nur von Menschen.
- Der Auftrag (Kartentext, Kommentare, Projektregeln) geht als Workflow-Input an GitHub und steht **im Protokoll des
  Laufs**, ebenso die Zusammenfassung. Bei öffentlichen Repositories ist beides öffentlich lesbar.
- Kartentexte aus fremden Quellen (z. B. importierte Issues) können den Agent beeinflussen. Er hat im Job Zugriff auf
  das Claude-Secret und das Netz.
- Aktions- und Recherche-Karten bekommen auch in der Cloud keine Shell (Eingabe `shell: false`). Ein vor AP 6.7
  kopierter Workflow kennt die Eingabe nicht; der Lauf bricht dann mit Hinweis ab. Vorlage neu übernehmen.
- Rückfragen, Freigaben und Plugin-Werkzeuge gibt es bei Cloud-Läufen nicht. „Nachbessern“ arbeitet auf demselben
  Branch weiter, aber in einer neuen Claude-Sitzung.
- Pushes des Workflow-Tokens lösen bei GitHub keine weiteren Workflows aus. Die CI läuft beim Öffnen des PRs; nach
  „Nachbessern“ muss sie gegebenenfalls von Hand neu gestartet werden.

## Rückmeldung

Runlane fragt die Actions-API alle 15 Sekunden ab. Ist der Webhook der GitHub-Verbindung eingerichtet (Ereignis
„Workflow runs“), reagiert sie sofort.
