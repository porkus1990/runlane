# Vom Solo-Paket zum Teamserver

Server und Web-App verwenden dieselbe Datenbank wie im [lokalen Paket](solo-install.md). Pro Datenverzeichnis darf genau ein Server Aufträge vergeben. Die zusätzliche SQLite-Sperre im Datenverzeichnis schützt vor einem zweiten Start mit demselben lokalen Verzeichnis. Sie kann zwei Kopien auf verschiedenen Rechnern nicht koordinieren. SQLite gehört auf eine lokale Platte.

## Probelauf und Umzug

1. Im Bereich Automatik die Vergabe pausieren. Offene Rückfragen und Freigaben klären, aktive Läufe abschließen und die Warteschlange protokollieren. Zugänge und Schlüsselversion, letzte erfolgreiche Sicherung sowie Änderungen seitdem erfassen. Änderungen in Git-Repositories und unveröffentlichte Arbeitskopien separat sichern.
2. Den Server stoppen. Die Quelle bis zur Entscheidung über den Rückweg gestoppt lassen. Bei einem lokalen Paket aus dessen Wurzel starten. Die folgenden Beispiele für Linux setzen den Standarddatenpfad voraus. Bei eigenen Datenpfaden entsprechend anpassen.

```sh
./runlane stop
export WERKBANK_DATA="${XDG_DATA_HOME:-$HOME/.local/share}/runlane"
./runtime/bin/node apps/server/src/main.ts transfer-check
```

Der Befehl erzeugt eine manuelle Sicherung ohne Tresorschlüssel. Er stellt eine zweite Kopie in einem privaten temporären Ordner her, prüft den Schlüssel gegen die gespeicherten Geheimnisse, vergleicht Tabellenzählungen, Verknüpfungen und Dateiinhalte und entfernt die Testkopie. Der Befehl lädt keine Plugins und startet keinen Server. Fehlende Schlüssel bei vorhandenen Geheimnissen, offene Läufe oder eine aktive Automatik stoppen die Probe. Für die Schlüsselübergabe nur einen separaten geschützten Kanal verwenden. Bei einer Instanz mit Umgebungsvariable muss der passende Schlüssel beim Prüfen verfügbar sein.

3. Nur den bestätigten Snapshot verschlüsselt zum Ziel übertragen. Die Sicherung enthält Datenbank, Anhänge und Plugins. Das Verfahren in [Betrieb](betrieb.md) und die Skripte unter `deploy/enterprise` beschreiben die Verschlüsselung. Die zur Sicherung gehörende Schlüsselversion, Repositories und offenen Git-Arbeiten getrennt übertragen. Rechte und Pfade für die neuen Runner prüfen.
4. Ein leeres Volume vorbereiten. Domain und Schlüssel über die geschützte Umgebung des Betreibers konfigurieren. Den Snapshot auf dem Ziel in ein vertrauliches Verzeichnis entpacken. Während der Prüfung ausgehende Anbieterzugriffe und Schreibaktionen am Ziel über die Netzrichtlinie sperren. Der folgende Aufruf startet nur das Wiederherstellungsprogramm.

```sh
docker compose -f docker-compose.vps.yml -f docker-compose.team.yml build werkbank
docker compose -f docker-compose.vps.yml -f docker-compose.team.yml run --rm --no-deps \
  -v "$SNAPSHOT:/source:ro" werkbank node apps/server/src/main.ts restore /source --require-key
```

5. Teamserver starten. Mit einem Testkonto die Anzahl sichtbarer Projekte und Karten, Rollen, Anhänge, offene Aktionen und Anmeldemöglichkeiten prüfen. Zeitpunkt der ersten erfolgreichen Anmeldung und des ersten erfolgreichen Testlaufs erfassen. Erst dann pro Projekt den passenden Runner autorisieren und nach Abgleich der offenen Aktionen den Zugriff auf Anbieter und die Automatik gezielt wieder freigeben.

```sh
docker compose -f docker-compose.vps.yml -f docker-compose.team.yml up -d
```

## Rechte und Betrieb

Das zusätzliche Compose-Profil aktiviert `WERKBANK_TEAM=1`, Caddy mit HTTPS, getrennte Runner und acht Stunden Sitzungsdauer als Vorgabe. Ein Serverstart mit aktiviertem eingebautem Runner oder ohne HTTPS-Ziel wird abgewiesen. Die bisherige VPS-Datei allein bleibt für vorhandene Installationen verwendbar. Das Profil setzt bei normaler Projekterstellung eine unabhängige Freigabe als Vorgabe. Bestehende und importierte Projekte einzeln prüfen. Für externe Aktionen eine zweite, aktive Person mit Prüfung oder Projektleitung eintragen. Im Teambereich warnt Runlane, falls diese Person fehlt.

Jede Person erhält ein eigenes Konto oder eine eigene OIDC-Zuordnung. Bei einer Rollenänderung wird die bisherige Sitzung beendet. Je Projekt einen Runner über den Gerätecode verbinden. Für bisherige globale Runner oder unbefristete Zugänge vor dem Wechsel einen neuen Zugang einplanen. Den alten Zugang widerrufen. Auf dem Runner Linux-Konto, geschützte Verzeichnisse und Systemdienst nach [Betrieb](betrieb.md#runner-auf-einem-anderen-rechner) einrichten. Für getrennte Vertrauensbereiche separate Hosts oder isolierte Worker verwenden.

Wird eine Antwort nach einer externen Aktion unterbrochen, vor der Wiederholung beim Anbieter nachsehen. Die Kennzeichnung `runner.shell-or-git` verlangt zusätzlich die Prüfung des Remote-Branches, der Commits, PRs und der von Setup oder Shell angestoßenen Aktionen. Direkte Aktionen auf dem Runner können außerhalb der Plugin-Freigaben stattfinden. Kein automatischer Ausgleich einer unbekannten externen Wirkung.

## Solo-Update prüfen

Der vorhandene Updatekanal zeigt verfügbare Versionen an. Das folgende Verfahren bereitet ein separat signiertes Archiv in einem neuen Verzeichnis vor. Die installierte Version bleibt während der Vorbereitung erhalten. Ein signiertes Paket und ein unabhängig bezogener öffentlicher Ed25519-Schlüssel des Herausgebers sind Voraussetzung. Der öffentliche Schlüssel darf nicht unkontrolliert mit demselben Archiv ersetzt werden. Die hier erzeugten lokalen Alpha-Archive haben keine Herausgebersignatur.

Der Paketbau legt neben dem Archiv die Datei mit der zusätzlichen Endung `.json` ab. Der Herausgeber signiert deren exakte Bytes und legt die binäre Signatur mit der zusätzlichen Endung `.sig` dazu. Die Metadaten enthalten Versionsnummer, Runner-Protokoll, Zielplattform, Archivprüfsumme und erwartete Größe nach dem Entpacken. Schlüssel gehören nicht in dieses Repo.

Die Automatik pausieren und offene Läufe abschließen. Einen vorhandenen Autostart der alten Version entfernen und die lokale Instanz stoppen. Den öffentlichen Schlüssel einmalig aus einer unabhängigen Quelle übernehmen. Vom alten Programmordner aus aufrufen.

```sh
./runlane update trust "$TRUSTED_PUBLIC_KEY"
./runlane update "$ARCHIVE" "$NEW_DIRECTORY"
```

Erst nach Prüfung von Signatur, Prüfsumme, Version, Zielplattform und Protokoll wird eine Kandidatenversion entpackt. Die Vorbereitung führt eine Sicherungsprobe durch und testet die Migration auf einer temporären Kopie. Nur bei Erfolg wird das Zielverzeichnis sichtbar. `upgrade.json` nennt die Versionen und den Sicherungspfad. Bei Abbruch oder voller Platte bleiben das alte Paket und der produktive Datenbestand erhalten. Genügend Platz für das entpackte Paket, Sicherung und Wiederherstellung einplanen. Nach einem Prozessabbruch können im Zielordner ein unvollständiges Paket `.runlane-update-*` und im privaten Datenordner eine Testkopie `solo-update-trial-*` zurückbleiben. Die Testkopie kann den Tresorschlüssel enthalten.

Unter Windows `runlane.cmd` verwenden. Das neue Paket mit demselben Datenpfad starten und nach erfolgreicher Prüfung für den Autostart registrieren. Die alte Version und deren Pfad behalten. Im Team entscheidet der Betreiber über den Wechsel der getesteten Images und der Runner.

## Rückweg

Bei Fehlverhalten Automatik anhalten und neue Schreibvorgänge sowie externe Wirkungen seit dem Snapshot festhalten. Autostart entfernen und die Zielinstanz stoppen. Beim Solo-Update den folgenden Befehl aus dem neuen Paket aufrufen. Die Vorschau zeigt die Version und den Snapshot. Die Bestätigung stellt den Snapshot mit der früheren Version wieder her und gibt deren Startort aus.

```sh
./runlane rollback
./runlane rollback --confirm
```

Ein Rückweg auf einen früheren Snapshot übernimmt spätere Änderungen nicht automatisch. Die Wiederherstellung legt den bisherigen Stand gesondert ab. Vor dem Fortsetzen der Automatik prüfen, welche Arbeiten nachgetragen und welche beim Anbieter bereits ausgeführt wurden.

## Warnungen

Die Prometheus-Regeln unter `deploy/enterprise/alerts.yml` beobachten Ausfälle, Auftragsstau, fehlende Sicherungen, Budget und verlorene Runner. Alternativ kann ein lokaler Empfänger die geschützten Metriken periodisch auswerten. Vorab einen privaten Ordner anlegen und für den Prüfmodus `WERKBANK_PUBLIC_URL` sowie `WERKBANK_METRICS_TOKEN` sicher bereitstellen.

```sh
node deploy/enterprise/check-alerts.mjs test "$PRIVATE_LOG"
node deploy/enterprise/check-alerts.mjs check "$PRIVATE_LOG"
```

Bei einer Warnung schreibt der Empfänger Zeitpunkt und Warnungstyp in die lokale Datei und beendet die Prüfung mit Code 2. Die Zustellung an eine tatsächliche Rufbereitschaft separat nachweisen.
