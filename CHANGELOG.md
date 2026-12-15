# Änderungen

[English](docs/en/changelog.md)

## 0.1.0-alpha.2 in Vorbereitung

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
