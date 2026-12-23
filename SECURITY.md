# Sicherheit

[English](docs/en/security.md)

Runlane ist im Alpha-Stadium. Verwende vertrauenswürdige Repositories, Plugins und Runner. Für den lokalen Einstieg ist der Docker-Port an die Loopback-Adresse gebunden.

Verbindungen, Automatikgrenzen, Unterbrechen eines Laufs und Merge erfordern eine Besitzersitzung. Projektleitungen und Reviewer dürfen in ihren Projekten Freigaben entscheiden und Pull Requests kommentieren. Entwickler und Projektleitungen können dort Läufe starten und abbrechen. [Rollen und Betriebsgrenzen](docs/enterprise.md).

## Vor dem ersten Agentenlauf

- Ein Git-Worktree trennt Änderungen am Code. Er isoliert keine Prozesse. Shell-Befehle laufen mit den Rechten des Runner-Benutzers.
- Der eingebaute Runner ist standardmäßig aus. Falls aktiviert, teilt er diese Rechte mit dem Server. Für getrennten Betrieb setze `RUNLANE_EMBEDDED_RUNNER=0` und richte einen [separaten Runner](docs/betrieb.md#server-und-agents-trennen) ein.
- Beschränke Git-Berechtigungen auf die benötigten Repositories. Prüfe Änderungen und externe Aktionen vor der Freigabe. Texte aus Issues, E-Mails und Dateien können Anweisungen an den Agenten enthalten.
- Bewahre Datenverzeichnis, Backups, Einrichtungslinks und Schlüssel vertraulich auf. Prüfe Protokolle und Screenshots vor der Weitergabe.

Das [Sicherheitsmodell](docs/sicherheit.md) beschreibt die Grenzen der Trennung und die verbleibenden Zugriffsrechte.

## Datenhaltung und Diagnose

Datenbank, Anhänge und verschlüsselte Verbindungsdaten liegen auf deiner Instanz. Bei Läufen gehen Aufgaben- und Repository-Daten an die konfigurierten Agenten und Anbieter, soweit der Lauf sie braucht. Externe Dienste erhalten die Daten der jeweils ausgeführten Aktion. Den Systembericht kannst du vor dem lokalen Download prüfen und vor einer Weitergabe bereinigen.

## Stand für den Unternehmenseinsatz

Alpha 2 ist pilotreif, hat aber **kein unabhängiges Audit** durchlaufen und ist nicht für Produktivdaten ohne eigene Abnahme freigegeben. Vor dem Pilot die [Betriebs-Checkliste](docs/betriebs-checkliste.md) abarbeiten. Nicht abgedeckt sind unter anderem Container-Isolation für Plugins (ihre `permissions` werden nicht erzwungen), eine verschlüsselte automatische Sicherung, SAML/SCIM und Hochverfügbarkeit. Die bekannten Grenzen stehen unter [Stand und bekannte Grenzen](docs/enterprise.md#stand-und-bekannte-grenzen). Unterlagen für eine Prüfung: [Architektur](docs/pruefung/architektur.md), [Abnahmeprotokoll (Vorlage)](docs/pruefung/abnahmeprotokoll-vorlage.md).

## Vertrauliche Meldungen

Nutze auf GitHub unter **Security** die private Meldefunktion, sofern sie verfügbar ist. Andernfalls bitte den Betreiber um einen vertraulichen Kontaktweg. Veröffentliche keine sensiblen Details in Issues. Für eine erste Meldung genügen Version, betroffene Funktion und mögliche Auswirkung.
