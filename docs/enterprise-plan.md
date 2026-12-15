# Runlane für den Einsatz im Unternehmen

Ausgangspunkt ist v0.1.0-alpha.1 (093719e). Ziel ist zunächst ein kontrollierter Pilot mit einer eigenen Instanz je Vertrauensbereich. Die Veröffentlichung eines neuen Releases und die Freigabe für Kundendaten sind getrennte Entscheidungen.

## Umsetzung und Reihenfolge

| Schritt | Aufgabe | Nachweis für die Abnahme |
|---|---|---|
| A1 | Server und Runner standardmäßig trennen. Lokale Entwicklung und simulierte Browserläufe explizit einschalten. Upgrade der Compose- und direkten Installationen beschreiben. | Ohne Auswahl kein lokaler Executor, ungültige Auswahl stoppt den Start. Demo und externe Runner funktionieren weiter. |
| A2 | Einschränkungen beim Zuteilen und vor dem Start erzwingen. Recherche mit und ohne Repository prüfen. | Ein inkompatibler Executor erhält weder Arbeitsauftrag noch Geheimnisse. Kein Setup- oder Testbefehl in eingeschränkten Läufen. |
| A3 | Sitzungslaufzeit und Widerruf zentralisieren. Ereignisströme und Terminal berücksichtigen. | Logout, Ablauf, Token-Entzug und Kontosperre beenden den jeweils betroffenen Zugriff. Andere Sitzungen bleiben erhalten. |
| A4 | Release, Doku und CI konsistent halten. Checks blockieren bei Fehlern. | Typecheck, Lint, Unit, Browser, Docker, Metadaten und Upgrade aus Alpha 1. Keine Veröffentlichung aus Pull Requests. |
| B1 | Projektmitgliedschaften und delegierte Rollen einführen. Globale Verwaltung beim Besitzer lassen. | Zwei Projekte und Benutzer, pro Rolle Lese- und Schreibtests. IDs, Kürzel, Listen, Suche, Verlauf, Freigaben und Live-Events prüfen. Unbekannte Routen bleiben gesperrt. |
| B2 | Projektbindung von API- und Runner-Tokens, bestehende globale Tokens inventarisieren. | Projektentfernung macht gebundene Tokens unbrauchbar. Runner erhalten ausschließlich passende Aufträge. |
| B3 | Konten, Zuweisungen und Sitzungen administrieren. | Rolle ändern, Zugang sperren, Sitzung beenden, Protokolle prüfen. Besitzer vor versehentlicher Aussperrung schützen. |
| C1 | OIDC mit expliziter Identitätsbindung, Autorisierungscode, PKCE, State und Nonce. MFA über Richtlinie des Identitätsanbieters. | Kein automatisches Verknüpfen über E-Mail. Fehlende MFA-Bestätigung, ungültige Rückgabe und deaktivierte Identität ablehnen. Mit echtem Unternehmens-IdP gesondert abnehmen. |
| C2 | Gehärtetes Runner-Profil, begrenzte Lebensdauer, Ressourcen, Netzwerk und Schlüssel. | Pro Auftrag frische Umgebung, kein Servervolume, kein Docker-Socket, keine Host-Anmeldung. Abbruch, Aufräumen, Egress und Mandantengrenze separat nachweisen. |
| C3 | Betriebszustand, Kennzahlen, Alarmregeln, Audit-Export und Aufbewahrung. | Keine Projekttexte oder Geheimnisse in Metriken. Verlust des Runners, Budget und überfällige Sicherung erkennbar. Export mit Zugangsschutz. |
| C4 | Externe verschlüsselte Sicherungen, Schlüssel getrennt verwalten. | Wiederherstellung in leeres Ziel mit Prüfung der Datenbank, Anhänge, Plugins und synthetischen Zugangsdaten. Falscher Schlüssel bricht ab. |
| D1 | Automatische Abhängigkeits-, Image-, Quellcode- und Geheimnisprüfungen, SBOM, signierte Herkunft. | Paket und Prüfsummen aus demselben Commit, Nachweis an Dateidigest gebunden. Externen CI-Lauf einschließlich Verifikation vor Veröffentlichung prüfen. |
| D2 | Last-, Ausfall- und Wiederanlauftests, Datenflussverzeichnis, Löschkonzept. | Messprotokoll mit Datensatz, Parallelität, Fehlerrate und Latenz. Verlorene Läufe und externe Aktionen abgleichen. |
| D3 | Hochverfügbarkeit für Installationen mit entsprechendem Betriebsziel. | Zwei Knoten, keine doppelten Jobs, Wiederverbindung nach Knotenausfall, konsistente Backups und Failover mit nachgewiesenen Wiederanlaufzeiten. |
| E | Unabhängige Prüfung und Pilotabnahme. | Befunde bewertet und nachgetestet, Betreiber und Kunde akzeptieren Restrisiken, Support- und Updateweg dokumentiert. |

## Berechtigungskonzept

* Besitzer verwalten Instanz, Benutzer, Integrationen, Ausführungsvorgaben und globale Geheimnisse.
* Projektleitungen koordinieren das Board und prüfen die Arbeit. Entwickler bearbeiten Karten und Läufe. Reviewer prüfen und entscheiden über delegierte Freigaben. Betrachter lesen zugewiesene Projekte.
* Ein neues Mitglied startet ohne Projekte. Neue Endpunkte benötigen eine explizite Entscheidung. Maschinenzugänge erhalten keine menschlichen Freigaberechte.
* Ein Team kann dieselbe Instanz benutzen, wenn es dem Betreiber und den ausgeführten Projekten vertraut. Unterschiedliche Kunden benötigen bis zur unabhängigen Abnahme getrennte Instanzen, Runner, Schlüssel, Speicher und Netzsegmente.

## Einführung und Rückweg

1. Besitzer, laufende Aufträge, Tokens, Repository-Berechtigungen und externe Anbieter erfassen. Nur Testdaten verwenden. Automatik pausieren und laufende Änderungen sichern.
2. Version, Daten und Schlüssel getrennt sichern. Wiederherstellung auf leerer Instanz prüfen. Identitätsanbieter zunächst optional mit Rückfallkonto testen.
3. Separaten Runner bereitstellen. Bestehende globale Tokens durch projektbezogene ersetzen, erst nach bestätigter Verbindung widerrufen. Den Test mit zwei Projekten wiederholen.
4. Eine Pilotgruppe zulassen. Fehlgeschlagene Läufe, abgelehnte Zugriffe, Warteschlange, Kosten und Backupalter beobachten. Bei unerwarteten Rechten, Datenverlust oder doppelten externen Aktionen sofort stoppen.
5. Für den Rückweg neue Instanz stoppen, alte Version mit ihrem eigenen Snapshot und passendem Schlüssel starten. Neuere Datenbank nie mit älterem Server öffnen. Externe Wirkungen vor Wiederanlauf abgleichen.

## Ausbau bei erhöhten Verfügbarkeitsanforderungen

Zuerst Zielwerte für Datenverlust, Ausfallzeit, Mandanten, Regionen und Spitzenlast je Betreiber festlegen. SQLite bleibt das Einzelknotenprofil. Für mehrere aktive Knoten müssen die synchronen Repository-Transaktionen auf asynchrone Datenzugriffe umgestellt werden. Danach PostgreSQL mit gesperrter Jobübernahme und zeitlich begrenzten Zuständigkeiten einführen. Externe Aktionen benötigen stabile Idempotenzschlüssel und einen Abgleich bei unbekanntem Ergebnis. Ereignisse transaktional speichern, nach Cursor ausliefern und knotenübergreifend benachrichtigen. Anhänge mit Prüfsumme und Versionskennung in Objektspeicher übernehmen. Abnahme durch Migration einer Kopie, Zeilen- und Dateiabgleich, simulierten Knotenausfall, Restore und dokumentierten Rückweg. Bis dahin nur einen aktiven Server betreiben.

## Entscheidungen außerhalb des Quellcodes

Betreiber bestimmen IdP, MFA-Nachweis, externe Speicher, Alarmempfänger, Aufbewahrung, Wiederanlaufziele und zulässige Anbieter. Bei Bedarf SCIM über einen getrennt autorisierten Provisionierungsdienst anbinden. Vor dem Produktivbetrieb sind ein externer Sicherheitstest und die Freigabe der tatsächlich genutzten Datenflüsse erforderlich. Diese Aufgaben können lokale Tests nicht bescheinigen.
