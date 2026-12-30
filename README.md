# Runlane

[English](README.en.md)

Runlane ist ein selbst gehosteter Arbeitsbereich für KI-Agenten. Die Übersicht zeigt dir, welche Aufträge gerade laufen, wo ein Agent eine Antwort braucht und welche Änderungen du prüfen kannst.

**Alpha für vertrauenswürdige Projekte.** Der eingebaute Runner ist standardmäßig deaktiviert. Verwende einen eigenen Runner ohne Zugriff auf Serverdaten. Beim Upgrade von Alpha 1 ist eine erneute Anmeldung erforderlich. [Teamzugriff, SSO und Betriebsgrenzen](docs/enterprise.md). Lies vor dem ersten Agentenlauf die [Sicherheitshinweise](SECURITY.md).

Aufgabenpläne, versioniertes Projektwissen und die Modellauswertung stehen im angemeldeten Arbeitsbereich bereit. Geplante Arbeit geht auch an echte Anbieter; die Kostenschätzung je Versuch ist dabei eine weiche Grenze, Tages- und Projektbudget halten wie bei jedem Lauf an. Nur mit strengem Budget (`strict_budget`) bleibt diese Vergabe bis zum Nachweis einer verbindlichen Obergrenze gesperrt. [Prüfstand und offene Abnahmen](docs/umsetzungsstand.md).

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/de/home-390.png">
  <img src="docs/media/workspace/de/home-1440.png" alt="Runlane · Übersicht mit offenen Aufgaben und laufenden Agenten">
</picture>

Der angemeldete Arbeitsbereich mit Beispieldaten. Öffne das Board, um Aufgaben zu verteilen, oder prüfe einen Pull Request direkt auf der Karte.

<details>
<summary>Board ansehen</summary>

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/de/board-390.png">
  <img src="docs/media/workspace/de/board-1440.png" alt="Runlane · Projektboard mit Aufträgen in verschiedenen Phasen">
</picture>

</details>

<details>
<summary>Änderungen prüfen</summary>

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/de/review-390.png">
  <img src="docs/media/workspace/de/review-1440.png" alt="Runlane · Pull Request mit Vorschau, Testergebnis und offenen Punkten">
</picture>

</details>

<details>
<summary>Integrationen ansehen</summary>

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/de/apps-390.png">
  <img src="docs/media/workspace/de/apps-1440.png" alt="Runlane · Integrationen mit GitHub, Gmail, Google Kalender und weiteren Diensten">
</picture>

</details>

[Tickets, Projektwerkzeuge und Einstellungen mit Bildern](docs/arbeitsbereich-ansichten.md) · [Arbeitsbereich und Startcheck](docs/workspace.md) · [Bildvergleich und Funktionstests](docs/abnahme-live.md)

[Solo installieren](docs/solo-install.md) · [Umzug, Teamprofil und Updates](docs/team-upgrade.md) · [Offline-Betrieb und Pilotnachweise](docs/solo-test.md)

**Mit Beispieldaten ausprobieren** Öffne in der laufenden App über das Kontomenü **Arbeitsbereich mit Beispieldaten öffnen** oder rufe `/practice/` direkt auf. Du kannst Aufträge vorbereiten, Rückfragen beantworten und Änderungen prüfen. Ein Neuladen setzt die Übung zurück. [Vergleich mit der Vorlage](docs/abnahme-praxis.md).

Bestehende Installationen verwenden weiterhin die Konfigurationsnamen `RUNLANE_*` und den Compose-Dienst `runlane`.

## Aufgaben ohne Kartenverschieben

Öffne als Besitzer das Projektboard und klicke neben dem Projektnamen auf **Auftragsautomatik**. Wähle **Beobachten** für eine Vorschau oder **Automatisch** für freigegebene Aufträge. Bei aktiver Option **Code-Karten aus „Bereit“ selbst starten** nimmt Runlane auch vorhandene geeignete Code-Karten der Reihe nach. Ein leeres Budget lässt die Kosten unbegrenzt. Mit `0` sperrst du kostenpflichtige Läufe. Prüfe die Vorschau, bevor du die Regel bestätigst. Mit **Umsetzen lassen** vergibst du eine Aufgabe direkt im Ticket. Runlane wartet auf Vorgänger, den passenden Runner und freies Budget. Im aufgeklappten Ticket siehst du die nächste Prüfung, die Kosten und offene Entscheidungen. Bestehende Projekte starten mit ausgeschalteter Auftragsautomatik.

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/de/order-390.png">
  <img src="docs/media/workspace/de/order-1440.png" alt="Ein Auftrag wartet auf seinen Vorgänger. Im Ticket sind Reservierung, Agent und Pause sichtbar.">
</picture>

Lokaler Test mit Beispieldaten im regulären Arbeitsbereich. [Projektboard](docs/media/workspace/de/automatic-board-1440.png) · [Automatik-Dialog](docs/media/workspace/de/automatic-settings-1440.png) · [Einrichtung und Grenzen](docs/auftragsautomatik.md) · [Prüfstand](docs/abnahme-automatik.md) · [Quellen und Rechte](docs/automation-sources.md)

## Lokal starten

Öffne **Runlane Start** im [Solo-Paket](docs/solo-install.md), um die Web-App auf deinem Rechner zu starten. **Runlane Runner** richtet nach Administratorfreigabe ein getrenntes Konto ein. Bestätige den Gerätecode für dein Projekt in der Web-App. Der lokale Git-Prüflauf benötigt keinen Modellzugang. Linux x64 ist lokal geprüft. Die Abnahme auf Windows, macOS und WSL steht aus.

### Docker Compose

Für diese Variante brauchst du Docker mit Compose ab 2.20. Führe im Projektordner diese Befehle aus.

```sh
docker compose up -d --build
docker compose logs runlane
```

1. Öffne den Einrichtungslink aus dem lokalen Log und erstelle dein Besitzerkonto. Behandle den Link vertraulich.
2. Öffne [Runlane](http://localhost:4317) und öffne die Demo aus der Projektübersicht. Für den ersten echten Lauf legst du ein Projekt an.
3. Für einen Code-Lauf brauchst du einen [Runner mit angemeldeter Agent-CLI](docs/betrieb.md), ein Repository und für Pull Requests die passende Git-Verbindung. Das Standard-Image enthält keine Agent-CLI.
4. Lege eine Code-Karte mit Titel und Beschreibung an. Öffne sie und wähle unter **Auftragsdetails → Agent** den Projektstandard, **Claude Code** oder **Codex CLI (OpenAI)**. Beide CLIs können auf demselben Runner eingerichtet sein. Für den nächsten Lauf zählt die Auswahl auf der Karte.
5. Öffne den Editor über die **Ticketkennung**, **Auftragsdetails** oder **Bearbeiten**. Dort kannst du Modell, Zeitplan und Abhängigkeiten festlegen. Schiebe die Karte nach **Umsetzung**. Unter **Läufe** siehst du den Fortschritt. Bereits eingereihte und laufende Aufträge behalten ihren Agenten.

Mit `docker compose down` stoppst du die Instanz. Das Datenvolume bleibt erhalten. Hinweise zu Backups und zur Wiederherstellung stehen im [Betriebshandbuch](docs/betrieb.md).

## Welcher Kartentyp passt?

| Typ | Beispiel | Ausführung |
| --- | --- | --- |
| Code | Einen Fehler beheben und Tests ausführen | Auf einem eigenen Git-Worktree mit Shell |
| Recherche | Zwei Ansätze anhand verfügbarer Quellen vergleichen | Ohne Shell, mit den erlaubten Werkzeugen |
| Aktion | Mit dem Gmail-Plugin einen Entwurf erstellen | Ohne Shell, mit konfigurierten Werkzeugen und Freigaben |

## Betrieb im Unternehmen

Version 0.1.0-alpha.4 ist für einen kontrollierten Pilot gedacht (eine Instanz je Vertrauensbereich), hat aber **kein unabhängiges Audit** durchlaufen. Stand und bekannte Grenzen nennt [Stand und bekannte Grenzen](docs/enterprise.md#stand-und-bekannte-grenzen); vor dem Pilot die [Betriebs-Checkliste](docs/betriebs-checkliste.md) abarbeiten. Unterlagen für eine Prüfung: [Architektur](docs/pruefung/architektur.md) und die [Vorlage für das Abnahmeprotokoll](docs/pruefung/abnahmeprotokoll-vorlage.md).

## Weiterführende Informationen

- [Installation, Remote-Runner und Backups](docs/betrieb.md)
- [Sicherheitsmodell und Grenzen](docs/sicherheit.md)
- [Plugins entwickeln](docs/PLUGINS.md)
- [Zur Entwicklung beitragen](CONTRIBUTING.md)
- [GitHub App und n8n](docs/integrations.md) · [Tickets, Wissen und Chat](docs/quellen-und-versand.md)
- [Funktionsstand und Nachweise](docs/alpha-status.md)
- [Abnahme Solo und Team](docs/abnahme-solo-team.md)
- [Fehlerhilfe](docs/fehlerhilfe.md) und [Upgrade mit Rückweg](docs/upgrade.md)
- [Umbenennung und Übergang](docs/umbenennung.md) (Werkbank → Runlane)
- [Änderungen](CHANGELOG.md)

Runlane steht unter der [MIT-Lizenz](LICENSE).
