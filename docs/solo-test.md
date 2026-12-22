# Solo-Start, Offline-Betrieb und Pilotnachweise

## Reproduzierbarer Ausgangsstand

Im Repo erzeugt dieser Befehl eine lokale Bestandsaufnahme mit isolierten Testdaten.

```sh
node scripts/solo-baseline.mjs
```

Der Bericht liegt unter `test-results/solo-baseline/baseline.json`. Für weitere Läufe einen neuen Ordner als Argument angeben, zum Beispiel `node scripts/solo-baseline.mjs test-results/plan/A01/REVISION/02`. Bereits vorhandene Versuche bleiben erhalten. Er enthält Revision, Laufzeit, den bisherigen Bildvergleich und den Status jeder Prüfung. Die Testinstanz startet zwei projektgebundene Runner, zwei Mitgliedskonten und zwei Projekte mit synthetischen Daten. Der lokale WebSocket-Test benötigt einen freien Loopback-Port. Das Skript misst 100, 1.000 und 10.000 Karten, baut die Weboberfläche und prüft die Hauptansichten gegen HTML und PDF. Chromium über `CHROMIUM_PATH` wählen. Für die PDF-Prüfung werden Python 3 mit PyMuPDF und Pillow benötigt. Die Logdateien nennen Fehler und übersprungene Tests.

Weitere Regressionstests laufen mit `pnpm test` und `pnpm e2e`. Die separaten Dialogvergleiche stehen in `scripts/compare-states.mjs`.

## Lokaler Solo-Betrieb

1. Verwende das [lokale Paket](solo-install.md) oder starte Docker Compose mit `docker compose up -d --build`.
2. Beim Start mit Compose öffne den Einrichtungslink aus `docker compose logs werkbank` und erstelle das lokale Besitzerkonto.
3. Lege ein Projekt an und verbinde einen eigenen Runner mit einer angemeldeten Agenten-CLI. Verwende dafür die Schritte in [Betrieb](betrieb.md) und beachte [Sicherheit](sicherheit.md). Der Runner erhält keinen Zugriff auf Serverdaten.
4. Erstelle eine Testkarte und verschiebe sie nach **Umsetzung**. Prüfe den Zustand unter **Läufe** und anschließend das Ergebnis am eigenen Branch.
5. Für einen gefahrlosen reproduzierbaren Softwaretest nutze `pnpm e2e`: dabei laufen Fake-Executor und Datenbank im E2E-Testprofil. Keine Agenten-CLI-Anmeldung oder Zugangsdaten sind nötig.

## Standby, Verbindungsausfall und pausierte Automatik

| Situation | Erwartetes Verhalten und Prüfung |
| --- | --- |
| Rechner oder Runner geht in Standby | Die Karte bleibt im zuletzt gespeicherten Zustand. Nach dem Aufwachen zuerst die Verbindung prüfen und dann den Laufstatus aktualisieren. Ein nicht abgeschlossener Lauf wird nicht als erfolgreich behandelt. |
| Runner verliert die Verbindung | Der Server zeigt den letzten bekannten Laufstatus. Bei Wiederverbindung den Laufverlauf prüfen, bevor ein Auftrag erneut gestartet wird, um doppelte Änderungen zu vermeiden. |
| Automatik ist pausiert | Es wird kein neuer Lauf gestartet. Karten und vorhandene Ergebnisse bleiben sichtbar. Nach dem Fortsetzen eine einzelne synthetische Karte ausführen und prüfen, dass genau ein Lauf beginnt. |
| Cloud-Modell nicht erreichbar | Ein Cloud-Modell ist offline nicht verfügbar. Die lokale Oberfläche und gespeicherte Daten können weiter zugänglich sein; Runlane verspricht keine lokale Modellinferenz. |

Ein optionaler mobiler Zugriff kann über ein privates Netz wie ein selbst betriebenes VPN erfolgen. Veröffentliche den Dienst nicht direkt im Internet. Verwende HTTPS und beschränke den Zugang auf bekannte Geräte. Der Server muss für den Zugriff erreichbar bleiben.

## Pilotprotokoll und Freigabe

Der Pilot ist ein geplantes Verfahren, kein behaupteter Live-Test. Es werden keine Personen durch das Skript kontaktiert. Vor echten Sitzungen müssen Einwilligung, ein freigegebenes Testprojekt, ein zulässiges Kostenlimit und die Testumgebung feststehen. Nutzerkennungen bleiben anonymisiert.

Lege ein leeres Protokoll an:

```sh
node scripts/pilot-evidence.mjs
```

Das JSON enthält sechs technische Prüffälle sowie fünf leere Sitzungszeilen. Pro Sitzung sind Startzeit, Erkennung einer Blockade, erfolgreiche Änderungen, Kosten, Wartezeit und Nacharbeit zu erfassen. Nicht ausgeführte Fälle bleiben `not-run`; erfundene Werte sind nicht zulässig. Keine Schlüssel oder personenbezogenen Angaben eintragen.

Mindestens vier von fünf selbstständigen Starts bei vorbereiteter Agenten-CLI in höchstens fünf Minuten. Alle fünf Personen erkennen eine Blockade in höchstens zehn Sekunden. Der Bericht muss Version, Revision, Tests mit Fehlern und Überspringungen, Plattformen, Kosten und Wartezeiten je erfolgreicher Änderung, offene Punkte und Rückweg ausweisen. Fehlende Live-Tests oder Plattformnachweise bleiben explizit offen und blockieren die jeweilige Freigabe.

## Einzelne technische Prüfungen

Alle Messungen verwenden isolierte Testdaten und benötigen keine echten Anbieterzugänge. Für vergleichbare Laufzeiten die Messungen nacheinander auf einem unbelasteten Rechner starten. Das Browserprogramm benötigt einen aktuellen Web-Build.

```sh
node scripts/check-pairing.mjs
node scripts/measure-board.mjs
node scripts/measure-workload.mjs --legacy
node scripts/measure-workload.mjs
CHROMIUM_PATH=/usr/bin/chromium node scripts/measure-overview.mjs
node --test deploy/solo/verify.test.mjs deploy/enterprise/check-alerts.test.mjs
node scripts/rehearse-update.mjs "$SOLO_ARCHIVE"
bash deploy/enterprise/check-runner-isolation.sh "$LOCAL_SERVER_IMAGE"
```

- Die Kopplungsprobe lädt den gebauten Runner vom lokalen Testserver, führt den Installer in einem temporären Home-Verzeichnis aus und prüft Erneuerung sowie Widerruf. Kontoprüfung und Systemdienst sind in dieser Probe simuliert.
- Der Größenvergleich liest dieselben 100, 1.000 und 10.000 Karten über beide API-Varianten. Er prüft die Sortierung, die Suche im Beschreibungstext, die Zähler sowie 520 Läufe. Für die kompakte Ansicht zählt er auch die Folgeseiten und die separate Zählerantwort.
- Der Lasttest führt pro Variante 3.600 logische Operationen aus. 40 Prozent laden das Board, 40 Prozent den Arbeitsbereich, 20 Prozent ändern eine Karte. Die zusätzliche Zahl der HTTP-Aufrufe erfasst jede Folgeseite. Die Messung erfolgt über Fastify im selben Prozess und umfasst keinen externen Netzweg. Die drei Durchgänge je Konfiguration werden einzeln ausgegeben.
- Die Browserprobe prüft 40 laufende und 60 während eines Verbindungsabbruchs verpasste Änderungen, einen Mitgliedschaftsentzug sowie 100 Aufrufe der Übersicht. Bei Bedarf die Teile mit `OVERVIEW_PHASE=live` und `OVERVIEW_PHASE=timing` trennen. Die Messung endet, wenn die befüllte Projektkachel, der Filter und der Board-Link bedienbar sind. Die Navigationen verwenden denselben Browserkontext.
- Die Updateprobe arbeitet mit dem lokal gebauten Paket in einem privaten temporären Ordner. Dort erhält die erste Kopie eine ältere Versionsnummer. Ein kurzlebiger Testschlüssel signiert ausschließlich Testmetadaten. Die Probe unterbricht die Vorbereitung, prüft danach die Update-Befehle und stellt den Snapshot über `runlane rollback --confirm` wieder her. Sie kontrolliert, dass der Rückweg spätere Änderungen separat sichert. Echte Versionswechsel mit anderen Datenbankschemata, Herausgebersignaturen und Stromausfälle werden separat getestet.
- Die Kontoprobe benötigt ein bereits vorhandenes, vertrauenswürdiges Debian-Serverimage, Docker und den gebauten Runner. Sie legt in einem kurzlebigen Container ohne Netzwerk und ohne Host-Verzeichnisse ein Testkonto an. Eine Testdatei simuliert die Berechtigungen des Docker-Sockets. Der Test prüft die Linux-Zugriffsrechte und die Startprüfung des Runners. Er aktiviert keinen systemd-Dienst.

## Offline-Formular

Öffne [Pilotprotokoll](../scripts/pilot-report.html) lokal im Browser. Das Formular lädt das unveränderte JSON aus `pilot-evidence.mjs` und exportiert einen bearbeiteten Stand mit derselben Schemaversion. Es verwendet keine Netzwerkverbindung und speichert Eingaben nur bis zum Schließen der Seite im Arbeitsspeicher. Sichere den Stand über **JSON herunterladen**. In die Freitextfelder gehören nur anonymisierte Beobachtungen.

Die Auswertung unterscheidet **Unvollständig**, **Bestanden** und **Nicht bestanden**. Trage auch Sitzungen ohne erfolgreiche Änderung und deren Aufwand ein. Vorgabewerte aus der leeren Vorlage gelten bis zur ausdrücklichen Erfassung als unbekannt. Kosten, Wartezeit und Nacharbeit je Erfolg erscheinen nur bei vollständig erfassten Bezugswerten und mindestens einer erfolgreichen Änderung. Ein bestandenes Protokoll ermöglicht die getrennte Erfassung einer Freigabeentscheidung.
