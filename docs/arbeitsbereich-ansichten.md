# Runlane im regulären Betrieb

## Eine Aufgabe bearbeiten

Öffne die Karte und klicke in **Auftragsdetails → Agent** auf den Agentennamen. Beim Überfahren der Karte erscheint ein Pfeil. Auf einem Touchscreen kannst du den Namen direkt antippen. Der Projektstandard und die explizite Auswahl für dieses Ticket stehen im selben Feld. Ein Wechsel zwischen Claude Code und Codex gilt für den nächsten Lauf. Bereits eingereihte und laufende Aufträge behalten ihren Agenten.

Klicke auf die **Ticketkennung** oder die Überschrift **Auftragsdetails**, um den vollständigen Editor zu öffnen. Am Desktop erscheint **Bearbeiten** auch beim Überfahren des Ticketkopfs oder beim Navigieren mit der Tabulatortaste. Die Schaltfläche **Zur Aufgabe** führt zur Leseansicht zurück. Bei fehlendem Schreibrecht bleibt die Karte schreibgeschützt.

![Aufgabeneditor mit Markdown, Startprüfung, Codex und den bearbeitbaren Feldern](media/workspace/tools/Editor.png)

## In einem Projekt arbeiten

Das Board in der Navigation zeigt die vier Phasen aus der Vorlage. Wähle im Filter ein Projekt aus und öffne das Kontomenü unten links. Auf dem Smartphone findest du das Konto im Menü oben links. **Projektboard** öffnet die konfigurierten Spalten dieses Projekts. Dasselbe Ziel erreichst du über den Board-Titel. Auf schmalen Bildschirmen stehen Projektwerkzeuge unter **Projektoptionen**.

![Projektboard mit frei konfigurierbaren Spalten, Status, Kartenaktionen, Aufgabenplanung und Projektwissen](media/workspace/tools/Projekt.png)

![Dialog zum Anlegen eines Projekts mit Kürzel und Projektvorlage](media/workspace/tools/ProjektDialog.png)

## Einstellungen und Werkzeuge finden

**Einstellungen → Alle Einstellungen** öffnet die Kontoseite. Besitzer sehen zusätzlich die Projekt-, Agenten-, Verbindungs- und Betriebsfunktionen. Der Filter behält angefangene Formulare bei. Ein Link wie `/settings#settings-runners` öffnet den gewünschten Bereich direkt. Über die globale Suche kannst du auch nach „Import“, „Systemdiagnose“, „Freigaben“ oder „Hilfe“ suchen. Angezeigt werden die für das Konto verfügbaren Ziele.

![Kontoeinstellungen, Sitzungen, Team und Automatik bei dunkler Systemeinstellung](media/workspace/tools/Einstellungen.png)

## Prüfumfang

Die Screenshots oben zeigen eine lokale Testinstallation mit Beispieldaten. Die [HTML-Vorlage](reference/Runlane.html) enthält sieben Hauptansichten sowie interaktive Zustände. Die [PDF](reference/Runlane-Mockups.pdf) enthält fünf dieser Ansichten in zwei Größen. Für die weiteren Werkzeuge gibt es keine eigene Bildvorlage. Sie verwenden die Gestaltung und Bedienmuster des Arbeitsbereichs. Live-Texte und zusätzliche Felder der echten Dienste sind in den jeweiligen Dialogen enthalten.

Die folgende Übersicht ordnet alle 20 registrierten Routen den Funktionen und den lokalen Browserprüfungen im Verzeichnis `e2e/` zu. Die letzte Spalte nennt Beispiele für die Abdeckung. Einzelne Testdateien prüfen mehrere Routen.

| Route | Funktion | Browserprüfung |
| --- | --- | --- |
| `/setup` | Erstes Konto und Übergang zur Einrichtung | `owner.setup.ts` |
| `/login` | Anmeldung, Fehler, Rückkehr zum Ziel, Startfarben der installierbaren App | `login.spec.ts` |
| `/welcome/{-$step}` | Einrichtung, Verbindungen, Projekt, Runner und Überprüfung | `system.spec.ts`, `setup-pairing.spec.ts` |
| `/` | Übersicht, Suche, neue Projekte und Aufgaben | `dashboard.spec.ts`, `workspace.spec.ts` |
| `/inbox` | Rückfragen, Prüfungen und rollenabhängige Entscheidungen | `settings-flows.spec.ts` |
| `/board` | Projektfilter, Phasen, neue Aufgabe | `workspace.spec.ts` |
| `/projects/$slug/{-$card}` | Eigene Spalten, Drag-and-drop, Filter und Projektoptionen. Alte Kartenlinks öffnen den Aufgabeneditor | `board.spec.ts`, `board-mobile.spec.ts`, `task-agent.spec.ts` |
| `/tasks/$slug/$ref` | Agent, Markdown, Repository, Runner, Modelle, Zeitplan, Abhängigkeiten und Pull Requests | `task-agent.spec.ts`, `review-live.spec.ts`, `schedule.spec.ts` |
| `/projects/$slug/planning` | Plan erstellen, überarbeiten und in Aufgaben überführen | `planning.spec.ts` |
| `/projects/$slug/knowledge` | Wissen suchen und versionieren | `planning.spec.ts`, `workspace-continuity.spec.ts` |
| `/agents` | Agenten, Runner, Modelle, Limits und Verlauf | `dashboard.spec.ts`, `runs.spec.ts` |
| `/runs/$id` | Schritte, Protokoll, Steuerung und Terminal | `runs.spec.ts` |
| `/approvals/{-$id}` | Liste und Details, Vorschau, Freigabe und Ablehnung | `approvals.spec.ts`, `settings-flows.spec.ts` |
| `/integrations` | Verbindungen anlegen, prüfen, ändern und trennen | `connect-live.spec.ts`, `workspace.spec.ts` |
| `/settings` | 21 Bereiche für Besitzer, Kontoeinstellungen für Mitglieder | `settings-*.spec.ts`, `microsoft-settings.spec.ts`, `team.spec.ts` |
| `/plugins/$id` | Plugin-Seite im isolierten Rahmen | `plugins.spec.ts` |
| `/import` | Quellen, Gruppierung, Analyse und Übernahme | `import.spec.ts` |
| `/system` | Diagnose, Aktualisierung und Exportvorschau | `system.spec.ts` |
| `/help/{-$topic}` | Themen und Hilfe | `help.spec.ts` |
| `/demo` | Getrennte, zurücksetzbare Simulation | `alpha-accessibility.spec.ts` |

Die globale Navigation, Suche, Kontomenüs, Bestätigungen sowie die Fehlerseite nutzen dieselbe Gestaltung. Der freiwillige Übungsbereich unter `/practice/` ist isoliert. Externe Anmeldeseiten und eigene Inhalte von Drittanbieter-Plugins werden vom jeweiligen Anbieter gestaltet.

## Nachvollziehen

- [Bildvergleich und 38 Live-Zustände](abnahme-live.md) beschreibt die Vergleichsskripte, erlaubten Abweichungen und API-Prüfungen.
- `pnpm e2e` startet die lokale Browserprüfung in einer frischen Testinstanz. Sie verwendet einen simulierten Executor. Die Tests setzen die Testverzeichnisse `data/e2e` und `data/e2e-projects` zurück.
- Die Prüfungen belegen die Bedienung mit lokalen Daten und API-Testantworten. Eine Abnahme mit echten Anbieterkonten, kostenpflichtigen Läufen oder einer bestehenden Installation auf einem anderen Computer bleibt separat.
