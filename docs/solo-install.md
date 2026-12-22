# Runlane Solo installieren

Das Solo-Paket enthält die Web-App, den Server, den Runner-Download und eine Node-Laufzeit mit passenden nativen Bibliotheken. Wähle das Paket für das Betriebssystem und die Architektur deines Rechners. Entpacke es in ein neues Verzeichnis, das unter deinem Benutzerkonto liegt. Die Installation benötigt weder Docker noch ein Quell-Repository.

## Start und Einrichtung

- Öffne **Runlane Start** im entpackten Ordner. Wähle im Linux-Dateimanager für die `.sh`-Datei **Als Programm ausführen**. Wenn der Dateimanager Programme im Terminal ausführen kann, wähle für **Runlane Runner** und **Runlane Autostart** diese Variante, damit du Gerätecode und Statusmeldung siehst.
- Entpacke unter Windows das ZIP mit dem Explorer auf ein lokales NTFS-Laufwerk. Den Entwicklermodus brauchst du dafür nicht.
- Entpacke unter WSL das Linux-Archiv im Linux-Dateisystem und starte es mit `./runlane start`. Der Standardbrowser unter Windows wird per WSL-Interop oder `wslview` geöffnet. Wenn WSL-Interop für einen getrennten Runner deaktiviert ist, öffne `http://127.0.0.1:4317` im Windows-Browser. Bei der Ersteinrichtung ohne Browserintegration verwende die unten beschriebene Einrichtung über Umgebungsvariablen.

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

**Runlane Autostart** richtet den Start bei der Anmeldung ein. Unter Windows ersetze `./runlane` in den Befehlen durch `runlane.cmd`. Der Autostart gilt für das aktuelle Konto. Linux verwendet `systemd --user`. WSL benötigt für den Autostart eine Distribution mit aktivem systemd und eine laufende WSL-Sitzung. macOS verwendet einen LaunchAgent, natives Windows eine interaktive Aufgabe der Windows-Aufgabenplanung. Das Paket muss am selben Ort bleiben, solange der Autostart darauf verweist. Der Autostart öffnet keinen Browser. `start` öffnet bei einem bereits laufenden Server dessen Oberfläche.

## Runner verbinden

1. Starte Runlane, richte dein Besitzerkonto ein und wähle ein Projekt.
2. Öffne **Runlane Runner** im entpackten Ordner. Der gleichwertige Aufruf lautet `./runlane runner setup` oder `runlane.cmd runner setup`. Bestätige die Administratorabfrage des Betriebssystems. Der Assistent richtet das getrennte Konto und dessen Arbeitsverzeichnisse ein.
3. Öffne in Runlane **Einstellungen → Runner** und bestätige den angezeigten Gerätecode für das Projekt. Der Code läuft nach fünf Minuten ab. Warte, bis der Runner dort als verbunden erscheint.
4. Lege lokale Repositories im `projects`-Ordner des Runner-Kontos ab. Installiere und melde die benötigte Agenten-CLI unter diesem Konto an. Git- und Anbieterzugänge werden im getrennten Konto eingerichtet.

Unter Linux legt die Einrichtung das Konto `runlane-runner` mit dem Ordner `/var/lib/runlane-runner` und einem systemd-Benutzerdienst an. macOS verwendet `_runlane_runner` unter `/private/var/lib/runlane-runner` und einen LaunchDaemon. Windows verwendet `RunlaneRunner`, eine Aufgabe der Windows-Aufgabenplanung und den durch ACLs geschützten Ordner `%ProgramFiles%\Runlane Runner\state`. Kopple den Runner nach einem Widerruf bei Bedarf mit `./runlane runner repair` erneut. Für WSL braucht die Isolation `[boot] systemd=true`, `[interop] enabled=false` und `[automount] enabled=false` in `/etc/wsl.conf`. Entferne auch manuell eingerichtete Windows-Laufwerkseinbindungen und starte diese Distribution nach Änderungen neu. Prüfe bei einem fehlenden lokalen Git- oder Modellzugang die Diagnose für das Runner-Konto.

Unter Windows öffnet **Runlane Codex Login** oder **Runlane Claude Login** die Anmeldung der installierten CLI unter `RunlaneRunner`. Bestätige die Administratorabfrage und schließe die Anmeldung im Fenster oder Browser des Runners ab. Die CLI muss dem Runner-Konto zur Verfügung stehen. Die Anmeldung und der Dienst verwenden dasselbe Windows-Profil. Der Zugriff auf das Dienstkonto ist mit Windows DPAPI und den Berechtigungen eines Administratorordners geschützt.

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
node deploy/solo/smoke.mjs /pfad/zum/erstellten-archiv
node scripts/rehearse-update.mjs /pfad/zum/erstellten-archiv
```

Für die Weitergabe muss die Lizenzdatei zur mitgelieferten Node-Version im Paket liegen. Der Build übernimmt sie aus der Node-Installation, sofern sie dort vorhanden ist. Andernfalls setze `RUNLANE_NODE_LICENSE` auf die passende Datei. Der Paketbau prüft SQLite und Argon2 am neuen Speicherort. Der Starttest entpackt das Archiv in einen frischen Ordner und prüft lokalen Start, Ersteinrichtung, mehrfaches Starten, Portkonflikt, Stopp, erneuten Start und Datenerhalt. Er benötigt keine produktiven Schlüssel und keinen Netzwerkdienst außerhalb des eigenen Rechners.

Die zum Archiv gehörende JSON-Datei dokumentiert Revision, Betriebssystem, Architektur, Node-Version, Archivgröße und SHA-256-Prüfsumme. Sie verweist auf `deploy/solo/files.json` im Archiv. Darin stehen die aufgelösten Paketversionen, ihre Speicherorte sowie Größen und Prüfsummen der Dateien. Lokale Builds mit Änderungen am Arbeitsstand sind im Manifest mit `dirty: true` gekennzeichnet. Der CI-Build für die Weitergabe verwendet einen sauberen Git-Arbeitsstand.

Für den jeweiligen Zielrechner gehören zur Abnahme der Start im Browser, Autostart und Neustart nach Anmeldung, Entfernen des Startdienstes, ein Update samt Rückweg und die Zugriffstrennung zum Runner. Natives Windows, macOS und WSL bleiben bis zu diesen Zielsystemprüfungen offen. Signaturen für die Weitergabe setzt der Betreiber mit seinen eigenen Freigabe- und Signierdaten um.
