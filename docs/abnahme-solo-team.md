# Runlane · Abnahme Solo und Team

Arbeitsbranch feature/runlane-workspace · Basis 58e7e80 · Programm e276d6d · 0.1.0-alpha.2

**Lokale Alpha für vertrauenswürdige Projekte. Die vollständige visuelle Abnahme, der Praxistest mit fünf Personen und die Freigabe für den Produktivbetrieb sind offen.**

Ein Server verwaltet Rechte und Aufträge. SQLite liegt auf seiner lokalen Platte. Die Web-App ist die gemeinsame Oberfläche. Für Code startet ein getrenntes Konto den Runner im jeweiligen Projekt. Der eingebaute Runner bleibt aus.

## Installation und Betrieb

Das unsignierte Linux-x64-Archiv in einen eigenen leeren Ordner entpacken und dort ./runlane start ausführen. Die App öffnet sich auf 127.0.0.1, standardmäßig auf Port 4317. Mit ./runlane stop beenden. Daten und Schlüssel liegen getrennt vom Programm.

Nur lokale Tests mit Beispieldaten und temporären Schlüsseln. Kein Produktivsystem wurde geändert, kein Paket veröffentlicht. Für einen Pilotversuch mit echten Konten gelten die bisherigen Sicherheitsgrenzen der Alpha.

## Prüfergebnis

719 von 724 Tests bestanden einschließlich der gesondert wiederholten Wiederherstellungsprobe. Vier Tests mit echter Claude-CLI und einer mit tmux wurden übersprungen. Hinzu kommen zwei bestandene Node-Prüfungen für Update und Warnungen. Alle 79 Browserfälle bestanden einschließlich der Nachläufe.

Der Test für die Wiederherstellung erreichte im Gesamtlauf unter Last sein Zeitlimit. Im gezielten Nachlauf bestand er. Die innere Wartezeit für den wieder aufgenommenen Auftrag blieb unverändert. Die Sprachmatrix, die Suche und die betroffenen Bedienabläufe wurden nach dem ersten Browserlauf gesondert geprüft.

14 HTML-Ansichten und zehn PDF-Bilder jeweils zweimal ohne abweichende Pixel. Für 134 von 134 Zuständen liegen Bildpaare vor. 45 stimmen pixelgenau überein, 89 weichen ab.

Die festen Fensterhöhen der Zustandsprüfung unterscheiden sich von den variablen Seitenhöhen der Hauptansichten. Die 134 Vorlagen schließen Grundansichten ein. Die Ergebnisse dürfen deshalb nicht addiert werden. Das HTML und die PDF-Vorlage sind im Original erhalten.

Die offenen Unterschiede betreffen unter anderem die Kontoverwaltung, die Aufgabendetails, die Rückfrage und die Ergebnisprüfung. Die App prüft etwa echte Zugangsrechte, speichert Antworten und öffnet die normalen Einstellungen. Auch sinnvolle Abweichungen zählen bei der geforderten Nulltoleranz als offen.

## Leistung

Unkomprimierte JSON-Bytes über alle Seiten von Board und Arbeitsbereich. Die kompakte Variante enthält zusätzlich die Zähler. Die Abfragen verwenden dieselben synthetischen Karten. Die Datenmenge ist getrennt von Browserzeiten und echter Teamlast zu bewerten.

| Karten | Bisher in Bytes | Kompakt in Bytes | Ersparnis |
|---|---|---|---|
| 100 | 108.884 | 47.195 | 56,66 % |
| 1.000 | 1.073.928 | 457.951 | 57,36 % |
| 10.000 | 10.746.026 | 4.596.426 | 57,23 % |

Die Browserprobe verwendet 1.000 synthetische Karten und 520 Läufe sowie ein Kontrollprojekt. Sie wartet auf die Projektkachel, den Filter und den Board-Link im selben Browserkontext. Unter einer Sekunde lagen 100 von 100 Aufrufen. Das 95. Perzentil lag bei 508,1 ms. Bei parallelem Bildvergleich lagen 79 von 100 Aufrufen unter einer Sekunde, das 95. Perzentil bei 1.503,7 ms.

Je 3.600 Operationen im Serverprozess, 40 % Board, 40 % Arbeitsbereich und 20 % Kartenänderungen. Durch die Folgeseiten entstehen 5.040 statt 3.600 HTTP-Aufrufe. Die Werte sind Mediane der drei 95. Perzentile in Millisekunden. Die Rechnerlast schwankt. Bei 1.000 Karten und zehn parallelen Abfragen lag die kompakte Variante bei 164,31 ms, die vollständige beim erneuten Test bei 159 ms.

| Projekte × Karten | Parallel | Erstanalyse | Vollständig | Kompakt |
|---|---|---|---|---|
| 1 × 100 | 1 | 7,38 | 11,91 | 7,77 |
| 1 × 100 | 10 | 41,45 | 58,54 | 45,53 |
| 10 × 100 | 1 | 25,01 | 38,33 | 41,62 |
| 10 × 100 | 10 | 110,64 | 154,32 | 179,06 |
| 1 × 1.000 | 1 | 27,21 | 35,49 | 33,31 |
| 1 × 1.000 | 10 | 130,01 | 159 | 164,31 |

## Grenzen der Prüfung

Die kompakte Abfrage spart Daten. Die zusätzlichen Seitenabrufe können die Antwortzeiten erhöhen. Beim Test mit zehn parallelen Abfragen lagen die 95. Perzentile der kompakten Variante für 1.000 Karten über denen der vollständigen Abfragen.

Bildpaare wurden mit lokalen API-Beispieldaten erfasst. Der Hauptlauf und gezielte Nachläufe verwenden dieselben unveränderten Vorlagen. Nachläufe ersetzen betroffene Aufnahmen bei korrigierten Testdaten oder geänderten Ansichten. Jeder von null verschiedene Pixelwert bleibt offen. Der Status einer Ansicht gilt für die geprüfte Fenstergröße.

Die Linux-Kontoprobe lief in einem isolierten Container mit einer Testdatei für die Socket-Rechte. Die Kopplung lief mit einem echten lokalen Testserver und simuliertem Systemdienst. Der Test ersetzt weder eine unabhängige Sicherheitsprüfung noch den Nachweis auf einem echten Arbeitsrechner. Ältere Runner melden Abbrüche noch im bisherigen Format. Vor einem Teamwechsel alle Runner aktualisieren.

Der Web-Build meldet ein großes JavaScript-Paket. Die Anwendung lädt die Übersicht weiterhin in einem Hauptpaket. Ein getrenntes Laden seltener Ansichten ist ein möglicher nächster Optimierungsschritt.

## Umsetzung nach Arbeitspaket

| Paket | Stand | Nachweis und Einschränkungen |
|---|---|---|
| A1 · Ausgangsstand und Tests festhalten | Lokal geprüft | Ein Befehl erzeugt die Testdaten für zwei Projekte, zwei persönliche Konten und zwei getrennte Test-Runner. Sechs Prüfungen, Größenvergleich, Build und Bildvergleich sind einzeln protokolliert. |
| A2 · Zugang und Projekt in der Oberfläche absichern | Lokal geprüft | Der Installationsbefehl enthält kein Geheimnis. Projektauswahl, Gültigkeit und Widerruf sind sichtbar. Die verdeckte Eingabe bleibt für manuelle Zugänge verfügbar. |
| A3 · Einmalige Kopplung auf dem Server | Lokal geprüft | Der Besitzer bestätigt Gerät und Projekt über einen fünf Minuten gültigen Code. Die einmalige Ausgabe ist gegen Parallelabruf abgesichert. Nicht bestätigte Zugänge bleiben gesperrt. |
| B1 · Runner-Paket und Anmeldung verbinden | Lokal geprüft | Runner 0.4.0 ist als Einzeldatei abrufbar. Die Kopplung vergibt einen Projektzugang für 30 Tage. Der Client schützt die Zugangsdaten und unterstützt Erneuerung sowie Abmeldung. |
| B2 · Code und Serverdaten trennen | Teilweise geprüft | Im isolierten Linux-Container konnte das Runner-Konto keine Serverdaten oder fremden Projekte lesen. Bei geänderten Dateirechten und beschreibbarer Socket-Testdatei verweigerte es den Start. Ein echter systemd-Dienst steht noch aus. |
| B3 · Geführter Start mit verständlichen Fehlern | Lokal geprüft | Der Assistent behandelt einen inaktiven Runner, fehlendes Git und fehlende CLI-Anmeldung. Der lokale Git-Test lief über einen echten WebSocket. Doppelklick, Neuladen und erneuter Start sind geprüft. |
| C1 · Lokales Paket für Linux erstellen | Linux x64 · Alpha | Das Paket startet unter Linux x64, erkennt einen belegten Port und erhält das Konto nach dem Neustart. Die mitgelieferte Node-Laufzeit ist 24.22.3. Autostart nach echter Systemanmeldung bleibt offen. |
| C2 · Windows und macOS als eigene Testziele | Gerätetest offen | Startdienste für Windows, WSL und macOS sind vorbereitet. Native Pakete, Systemanmeldung, Datentrennung, Update und Signatur sind dort ungeprüft. |
| C3 · Solo-Start und Betrieb ohne Netz erklären | Dokumentiert | Die Anleitung behandelt den leeren Start, fehlendes Netz, pausierte Vergabe, Standby und privaten Fernzugriff. Reale Schlafzyklen wurden nicht nachgestellt. |
| D1 · Sicherung und Umzug als Trockenlauf | Lokal geprüft | Die Wiederherstellung prüft Schlüssel, Datenbank, Verknüpfungen, Anhänge und Plugins. Eine lokale Sperre verhindert zwei Server am selben Datenverzeichnis. Getrennte Kopien auf zwei Rechnern erfordern einen kontrollierten Wechsel. |
| D2 · Teamprofil mit HTTPS und Rollen | Teilweise geprüft | Compose-Konfiguration, HTTPS-Pflicht, Projektgrenzen, persönliche Sitzungen und unabhängige Freigaben sind lokal geprüft. Öffentliches HTTPS und echte SSO-Konten stehen aus. |
| D3 · Verteilte Ausführung und externe Wirkungen | Teilweise geprüft | Zwei getrennte Test-Runner erhielten nur eigene Aufträge. Bei fehlender Bestätigung blockiert ein unklarer Shell- oder Git-Effekt die Wiederholung bis zur Klärung. Externe Anbieter waren simuliert. |
| E1 · Kompakte Listen und belastbare Messung | Größenziel erreicht | Bei 1.000 Karten sinkt die Datenmenge für Board, Arbeitsbereich und Zähler um 57,36 Prozent. Suche, Reihenfolge und Seitenwechsel wurden bis 10.000 Karten geprüft. |
| E2 · Änderungen und Wiederverbindung | Lokal geprüft | Alle 100 Änderungen wurden angezeigt, davon 60 nach dem Verbindungsabbruch. Zugriffsentzug und erneute Anmeldung hinterließen keine fremden Karten. Unter einer Sekunde lagen 100 von 100 Aufrufen. Das 95. Perzentil lag bei 508,1 ms. |
| E3 · Einheitlicher Assistent für Verbindungen | Teilweise geprüft | Der Verbindungsassistent zeigt Konto, Rechte, letzte Prüfung und Widerruf. Lokale Anbieterprüfungen bestätigen keine echten Schreibrechte. Neue vollständige Anbieterabläufe sind im getrennten Ausbauplan. |
| F1 · Updates, Sicherung und Warnungen | Teilweise geprüft | Signatur-, Versions-, Protokoll- und Speicherprüfung sowie lokale Testwarnung sind eingerichtet. Herausgebersignatur und echte Alarmwege stehen aus. |
| F2 · Alle Ansichten und Dialoge abgleichen | Abnahme offen | 14 HTML-Ansichten und zehn PDF-Bilder jeweils zweimal ohne abweichende Pixel. Für 134 von 134 Zuständen liegen Bildpaare vor. 45 stimmen pixelgenau überein, 89 weichen ab. |
| F3 · Pilot und Freigabebericht | Pilot offen | Sechs Aufgaben und fünf anonyme Teilnehmerplätze sind vorbereitet. Ein freigegebener echter Modelllauf, fünf neue Personen, Kosten und Nacharbeit je Erfolg fehlen. |

## Update und Rückweg

Im Probelauf dauerte die Vorbereitung 17.937 ms und das Zurückspielen 5.494 ms. Eine spätere Änderung fehlte erwartungsgemäß im Snapshot. Bei der getrennten Wiederanlaufprobe war die Anmeldung nach 1.047 ms möglich und der erste Testauftrag nach 2.274 ms abgeschlossen.

Diese Probe simuliert eine ältere Versionsnummer in einer privaten Kopie desselben Programms. Der Prüfprozess wurde einmal beim Start unterbrochen. Der Signierschlüssel war nur für die Probe gültig. Eine tatsächlich ältere Programmversion und ein Stromausfall sind nicht geprüft.

Bei falschen Rechten, unklarer externer Wirkung oder Datenverlust die Vergabe pausieren. Offene Vorgänge und spätere Änderungen sichern. Den Zielserver stoppen, passenden Snapshot und Schlüssel prüfen und nur eine Instanz starten. Externe Aktionen vor jeder Wiederholung abgleichen.

Prüfprogramme und genaue Schritte stehen in docs/solo-test.md, docs/solo-install.md und docs/team-upgrade.md. Die tatsächlichen Einzelvergleiche sind offline im Bildvergleich sowie im ZIP mit PNG-Dateien enthalten.
