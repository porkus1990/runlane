# Änderungen

[English](docs/en/changelog.md)

## Unveröffentlicht

- Eine Karte kann ihr Repository aus dem Projekt wählen. Der Runner meldet Werkzeuge, die er vermisst; verbindlich sind nur die Pflichtwerkzeuge des Projekts.
- Checklisten behalten beim Abhaken den Tastaturfokus.
- Browsertests laufen mit `make e2e-parallel` in drei Teilen gleichzeitig. Commits brauchen eine GitHub-noreply-Adresse.

## 0.1.0-alpha.3 · Lokaler Kandidat

- Runner 0.5.0 und plattformspezifische Starter. Für GitHub App und Berechtigungsprüfungen alle Runner aktualisieren.
- Durchsuchbare Einstellungen, projektabhängige Aktionen im Posteingang, kleinere Seitenabrufe und separat geladene Ansichten.
- GitHub App, n8n, Ticketabgleich, versionsgebundene Wissensquellen, Antworten im Chat und externe Alarme. Anbieterprüfung bisher mit Testdaten.
- Zusätzliche Sicherungen vor wiederholtem Versand sowie nach fehlgeschlagenen oder unterbrochenen CLI-Läufen.

## 0.1.0-alpha.2 · Lokaler Kandidat

- Der eingebaute Runner ist standardmäßig aus. Vor der Migration [Umstieg und Teamzugriff](docs/enterprise.md) lesen. Das Upgrade beendet bestehende Sitzungen.
- Projektrollen, projektgebundene Tokens, SSO, widerrufbare Sitzungen und Sandbox für Plugin-Seiten.
- Einmal-Runner, Metriken und Alarmregeln, externer Backup-Test und signierte Herkunft im Kandidatenworkflow.

## 0.1.0-alpha.1

- Projektboards mit Karten für Code, Recherche und Aktionen, Abhängigkeiten und Rückfragen.
- Eingebauter Runner und Remote-Runner mit separaten Git-Worktrees für Code-Aufgaben.
- Git-Anbindungen, Pull Requests und Statusanzeigen für Läufe.
- Plugins für Gmail und Google Kalender mit Freigaben.
- Lokaler Docker-Betrieb, Backup und Wiederherstellung.
- Direkter GitHub-Merge aus der Karte mit Vorschau und Bestätigung.
- Ausführerauswahl mit Runner-Status und Prüfung der ChatGPT-Anmeldung beim eingebauten Runner.
- Kompakte Board-Ansicht und mobile Navigation zwischen Spalten.
- Der Cockpit-Import erkennt persönliche Zuweisungen anhand einzelner Namen, auch mit dem Zusatz „kurz“. Unbekannte einteilige Agentennamen können dabei als Person gelten.
- Übersicht mit Posteingang, Laufstatus, gemeldeten Tageskosten und projektübergreifender Aufgabenerstellung.
- Globale Suche mit lokalen Favoriten sowie Agentenverwaltung mit durchsuchbarem Laufverlauf.
- Karten mit Schnellaktionen, Agentenprofilen, Teilaufgaben und optionalem Prüfbericht nach erfolgreicher Umsetzung.
- Projektvorlagen für Agentenregeln in Flutter-, Web-, Backend- und Unreal-Engine-Projekten.
- GitHub-Dateivergleich und allgemeine PR-Kommentare in der Karte.
- Lauf unterbrechen und mit einer neuen Anweisung in einem Folgelauf fortsetzen.

- Deutsche und englische Oberfläche und Hilfe, lokale Demo und Systemdiagnose.

Vor dem Update die passende Sicherung und den Master-Key außerhalb des Volumes verwahren. Der [Rückweg](docs/en/upgrade.md) benötigt die vorherige Version und die zugehörige Sicherung. [Funktionsstand und offene Nachweise](docs/alpha-status.md).
