# Sicherheit

Nimm an, dass ein Agent durch Texte aus Mails, Issues oder Webseiten fremdgesteuert werden kann. Die ganze Beschreibung steht in `docs/sicherheit.md`.

## Was geschützt ist

- Geheimnisse liegen verschlüsselt im Tresor, werden nur maskiert angezeigt und in Protokollen geschwärzt.
- Der Agent bekommt **kein** Token zum Pushen; pushen und Pull Requests öffnen macht der Runner. Push-Versuche sind zusätzlich gesperrt.
- Plugins laufen im Server. Der Agent sieht ihre Geheimnisse nicht, nur die freigegebenen Werkzeuge.
- Aktions- und Recherche-Karten und Läufe mit Plugin-Geheimnissen (auch Gmail) laufen ohne Shell. Danach führt der Runner auch keine Tests aus.
- Das Web-Terminal öffnet nur deine Browser-Sitzung; `!`, `/`, `#` und `&` am Zeilenanfang lösen dort nichts aus.
- Freigeben geht nur in deiner Browser-Sitzung, nicht mit einem API-Token. Auch Freigabestufen, Repositories und Befehle eines Projekts ändert nur die Anmeldung.
- Texte aus GitHub-Issues und aus der Repository-Analyse stehen im Auftrag als fremder Text markiert. Das ist ein Hinweis an den Agent, keine Sperre.
- `gemini-cli` läuft ohne Sandbox und ohne Rückfragen und startet deshalb nur, wenn der Runner mit `RUNLANE_GEMINI_YOLO=1` läuft.

## Was nicht geschützt ist

**Runlane hat keine Sandbox.** Läuft ein Agent mit Shell (Code- und Neues-Projekt-Karten) als derselbe Benutzer auf demselben Rechner wie der Server, kann er `master.key` und die Datenbank lesen und ändern, also alle Geheimnisse entschlüsseln und sich Freigaben selbst erteilen. Auch `setup_command`, `test_command` und CI führen Code aus dem Repository aus.

Wer Geheimnisse wirklich schützen will, trennt Server und Agents:

- anderer Benutzer ohne `sudo` und ohne Gruppe `docker`, Server mit `RUNLANE_EMBEDDED_RUNNER=0`, oder
- Server und Runner in getrennten Containern ohne gemeinsames Volume und ohne Docker-Socket, oder
- Server auf einem VPS, Code-Läufe auf deinem PC.

Der eingebaute Runner ist standardmäßig aus. Die Schritte für einen eigenen Benutzer stehen in `docs/betrieb.md`, Abschnitt „Server und Agents trennen“.

Auch getrennt bleibt für den Agent erreichbar, was der Runner selbst braucht: Claude-Anmeldung, Runner-Token und die Git-Tokens und API-Schlüssel der Läufe. Begrenze Git-Tokens auf die nötigen Repositories.

## Zugänge und Sitzungen

- **API-Tokens** laufen ab: standardmäßig nach 90 Tagen, höchstens nach 365 (`RUNLANE_TOKEN_MAX_DAYS`). Ohne Projektbindung dürfen sie nur lesen, außer der Besitzer bestätigt Schreibrechte ausdrücklich. Ältere unbefristete Tokens meldet die Diagnose.
- **Reichweite von Schlüsseln:** Bei einer Verbindung legst du unter „Reichweite für Läufe“ fest, ob der Schlüssel an Läufe aller Runner, nur ausgewählter Projekte oder an keine geht. „Alle Runner“ nur wählen, wenn alle Runner vertrauenswürdig sind.
- **Sitzungen:** Unter [Einstellungen](/settings) → „Konto“ siehst du deine angemeldeten Geräte und beendest alle anderen. Ohne Aktivität endet eine Sitzung nach 8 Stunden (`RUNLANE_SESSION_IDLE_MINUTES`).

## Außerdem

- Schalte Branch-Schutz beim Git-Anbieter ein.
- Ohne `https` gehen Passwörter, Tokens und Geheimnisse unverschlüsselt durchs Netz.
- Plugins sind Programme mit deinen Rechten; die angegebenen Berechtigungen werden nicht technisch erzwungen.
- Hinter einem Reverse-Proxy `RUNLANE_TRUST_PROXY` setzen (in `docker-compose.vps.yml` schon eingetragen), sonst gilt das Login-Limit für alle gemeinsam.
- Das Sicherheitsmodell mit den Grenzen steht in `docs/sicherheit.md`.

Unter [System](/system) lässt sich ein Diagnosebericht vor dem lokalen Download prüfen. Unter [Einstellungen](/settings) kannst du nicht mehr benötigte Tokens widerrufen oder Verbindungen und Plugins entfernen.
