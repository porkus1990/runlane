# Runlane

[English](README.en.md)

Runlane ist ein selbst gehostetes Kanban-Board für KI-Agenten. Du beschreibst eine Aufgabe auf einer Karte und schiebst sie nach **Umsetzung**. Ein Runner führt sie aus. Rückfragen beantwortest du direkt auf der Karte. Bei Code-Aufgaben prüfst du das Ergebnis auf einem eigenen Branch oder in einem Pull Request.

**Alpha für vertrauenswürdige Projekte.** Der eingebaute Runner ist standardmäßig deaktiviert. Verwende einen eigenen Runner ohne Zugriff auf Serverdaten. Beim Upgrade von Alpha 1 ist eine erneute Anmeldung erforderlich. [Teamzugriff, SSO und Betriebsgrenzen](docs/enterprise.md). Lies vor dem ersten Agentenlauf die [Sicherheitshinweise](SECURITY.md).

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/alpha/de/overview-390.png">
  <img src="docs/media/alpha/de/overview-1440.png" alt="Runlane-Projektübersicht mit synthetischen Beispieldaten für Radatlas">
</picture>

[Arbeitsbereich, Startcheck und Abnahme](docs/workspace.md) · [Produktseite und Demo-Rundgang](site/alpha/index.html)

[Solo installieren](docs/solo-install.md) · [Umzug, Teamprofil und Updates](docs/team-upgrade.md) · [Offline-Betrieb und Pilotnachweise](docs/solo-test.md)

**Mit Beispieldaten ausprobieren** Öffne in der laufenden App über das Kontomenü **Arbeitsbereich mit Beispieldaten öffnen** oder rufe `/practice/` direkt auf. Du kannst Aufträge vorbereiten, Rückfragen beantworten und Änderungen prüfen. Ein Neuladen setzt die Übung zurück. [Vergleich mit der Vorlage](docs/abnahme-praxis.md).

Bestehende Installationen verwenden weiterhin die Konfigurationsnamen `WERKBANK_*` und den Compose-Dienst `werkbank`.

## Lokal starten

Öffne **Runlane Start** im [Solo-Paket](docs/solo-install.md), um die Web-App auf deinem Rechner zu starten. **Runlane Runner** richtet nach Administratorfreigabe ein getrenntes Konto ein. Bestätige den Gerätecode für dein Projekt in der Web-App. Der lokale Git-Prüflauf benötigt keinen Modellzugang. Linux x64 ist lokal geprüft. Die Abnahme auf Windows, macOS und WSL steht aus.

### Docker Compose

Für diese Variante brauchst du Docker mit Compose ab 2.20. Führe im Projektordner diese Befehle aus.

```sh
docker compose up -d --build
docker compose logs werkbank
```

1. Öffne den Einrichtungslink aus dem lokalen Log und erstelle dein Besitzerkonto. Behandle den Link vertraulich.
2. Öffne [Runlane](http://localhost:4317) und öffne die Demo aus der Projektübersicht. Für den ersten echten Lauf legst du ein Projekt an.
3. Für einen Code-Lauf brauchst du einen [Runner mit angemeldeter Agent-CLI](docs/betrieb.md), ein Repository und für Pull Requests die passende Git-Verbindung. Das Standard-Image enthält keine Agent-CLI.
4. Lege eine Code-Karte mit Titel und Beschreibung an. Schiebe sie nach **Umsetzung**. Unter **Läufe** siehst du den Fortschritt.

Mit `docker compose down` stoppst du die Instanz. Das Datenvolume bleibt erhalten. Hinweise zu Backups und zur Wiederherstellung stehen im [Betriebshandbuch](docs/betrieb.md).

## Welcher Kartentyp passt?

| Typ | Beispiel | Ausführung |
| --- | --- | --- |
| Code | Einen Fehler beheben und Tests ausführen | Auf einem eigenen Git-Worktree mit Shell |
| Recherche | Zwei Ansätze anhand verfügbarer Quellen vergleichen | Ohne Shell, mit den erlaubten Werkzeugen |
| Aktion | Mit dem Gmail-Plugin einen Entwurf erstellen | Ohne Shell, mit konfigurierten Werkzeugen und Freigaben |

## Weiterführende Informationen

- [Installation, Remote-Runner und Backups](docs/betrieb.md)
- [Sicherheitsmodell und Grenzen](docs/sicherheit.md)
- [Plugins entwickeln](docs/PLUGINS.md)
- [Zur Entwicklung beitragen](CONTRIBUTING.md)
- [GitHub App und n8n](docs/integrations.md) · [Tickets, Wissen und Chat](docs/quellen-und-versand.md)
- [Funktionsstand und Nachweise](docs/alpha-status.md)
- [Abnahme Solo und Team](docs/abnahme-solo-team.md)
- [Fehlerhilfe](docs/fehlerhilfe.md) und [Upgrade mit Rückweg](docs/upgrade.md)
- [Änderungen](CHANGELOG.md)

Runlane steht unter der [MIT-Lizenz](LICENSE).
