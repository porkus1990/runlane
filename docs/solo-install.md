# Runlane Solo installieren

Das Solo-Paket enthält die Web-App, den Server, den Runner-Download und eine Node-Laufzeit mit passenden nativen Bibliotheken. Wähle das Paket für das Betriebssystem und die Architektur deines Rechners. Entpacke es in ein neues Verzeichnis, das unter deinem Benutzerkonto liegt. Die Installation benötigt weder Docker noch ein Quell-Repository.

## Start und Einrichtung

- Linux, macOS und WSL verwenden `./runlane start`.
- Natives Windows verwendet `runlane.cmd start`. Entpacke das TAR-Archiv mit einem Programm, das die relativen Verknüpfungen erhält. Abhängig von der Windows-Konfiguration ist dafür der Entwicklermodus nötig.

Runlane startet auf `http://127.0.0.1:4317`. Sobald der Server und seine Datenbank erreichbar sind, öffnet der Starter den Browser. Beim ersten Start öffnet er den einmaligen Link zur Besitzer-Einrichtung. Solange das Konto fehlt, öffnet ein erneuter Start den Link des laufenden Servers. Nach der Einrichtung öffnet er die Startseite.

`start --no-browser` startet ohne Browser. Das ist für automatisierte Prüfungen und für die Vorbereitung der Instanz gedacht. Für die Ersteinrichtung ohne grafischen Desktop kannst du die Besitzer-Anmeldung mit den unterstützten Umgebungsvariablen `WERKBANK_OWNER_EMAIL` und `WERKBANK_OWNER_PASSWORD` vorbereiten. Verwende dafür die geschützte Umgebung des lokalen Kontos.

| Aktion | Befehl |
| --- | --- |
| Erreichbarkeit prüfen | `./runlane status` |
| Beenden | `./runlane stop` |
| Git und Agentenprogramme suchen | `./runlane doctor` |
| Beim Anmelden starten | `./runlane service install` |
| Startdienst prüfen | `./runlane service status` |
| Startdienst entfernen | `./runlane service uninstall` |

Unter Windows ersetze `./runlane` durch `runlane.cmd`. Der Autostart gilt für das aktuelle Konto. Linux verwendet `systemd --user`. WSL benötigt für den Autostart eine Distribution mit aktivem systemd und eine laufende WSL-Sitzung. macOS verwendet einen LaunchAgent, natives Windows eine interaktive Aufgabe der Windows-Aufgabenplanung. Das Paket muss am selben Ort bleiben, solange der Autostart darauf verweist. Der Autostart öffnet keinen Browser. `start` öffnet bei einem bereits laufenden Server dessen Oberfläche.

## Daten und Port

| System | Datenverzeichnis |
| --- | --- |
| Linux und WSL | `$XDG_DATA_HOME/runlane` oder `~/.local/share/runlane` |
| macOS | `~/Library/Application Support/Runlane` |
| Natives Windows | `%LOCALAPPDATA%\Runlane` |

Du kannst `WERKBANK_DATA` und `WERKBANK_PORT` in der Umgebung des Starters setzen. Verwende beim Starten, Prüfen und Beenden dasselbe Datenverzeichnis. Beim Installieren des Startdienstes werden der absolute Datenpfad und der Port übernommen. Liegt auf dem Port bereits ein anderer Dienst, prüfe als Erstes `solo.log` im Datenverzeichnis. Setze bei Bedarf einen freien Port und starte Runlane erneut.

Zum Entfernen beendest du Runlane, entfernst bei Bedarf den Startdienst und löschst nur das entpackte Programmverzeichnis. Datenbank, Anhänge, Schlüssel und Sicherungen bleiben im Datenverzeichnis. Dieses Verzeichnis gehört ausschließlich zum Serverkonto. Runner und deren Arbeitspfade richtest du separat ein.

Board und Demo sind lokal verfügbar. Git und eine gegebenenfalls benötigte Agenten-CLI kommen auf den getrennten Runner. `doctor` prüft, welche Programme auf dem aktuellen Rechner aufrufbar sind. Für Agenten-Anmeldung und Runner-Zustand öffne die Einrichtung oder die Systemdiagnose. Lokale Git-Prüfungen benötigen keinen Modellzugriff. Modellanbieter und externe Dienste können während einer Netzunterbrechung ausfallen.

## Paket bauen und prüfen

Erstelle das Archiv auf der Zielplattform mit Node.js ab 22.18, unterstützter Plattformarchitektur und für dieses System installierten Abhängigkeiten. Verwende unter Linux das Build-System mit der ältesten noch unterstützten Laufzeitbibliothek. Die Bezeichnung `linux` beschreibt die mitgelieferte Node-Laufzeit. WSL wird als eigener Betriebsfall geprüft.

```sh
pnpm install --frozen-lockfile
pnpm --filter @werkbank/web build
pnpm --filter @werkbank/runner build
node deploy/solo/package.mjs /pfad/zur/ausgabe
node deploy/solo/smoke.mjs /pfad/zum/runlane-VERSION-PLATTFORM-ARCH.tar.gz
```

Für die Weitergabe muss die Lizenzdatei zur mitgelieferten Node-Version im Paket liegen. Der Build übernimmt sie aus der Node-Installation, sofern sie dort vorhanden ist. Andernfalls setze `RUNLANE_NODE_LICENSE` auf die passende Datei. Der Paketbau prüft SQLite und Argon2 am neuen Speicherort. Der Starttest entpackt das Archiv in einen frischen Ordner und prüft lokalen Start, Ersteinrichtung, mehrfaches Starten, Portkonflikt, Stopp, erneuten Start und Datenerhalt. Er benötigt keine produktiven Schlüssel und keinen Netzwerkdienst außerhalb des eigenen Rechners.

Für den jeweiligen Zielrechner gehören zur Abnahme der Start im Browser, Autostart und Neustart nach Anmeldung, Entfernen des Startdienstes, ein Update samt Rückweg und die Zugriffstrennung zum Runner. Natives Windows, macOS und WSL bleiben bis zu diesen Zielsystemprüfungen offen. Signaturen für die Weitergabe setzt der Betreiber mit seinen eigenen Freigabe- und Signierdaten um.
