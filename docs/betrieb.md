# Betrieb

[English](en/operations.md) · [Fehlerhilfe](fehlerhilfe.md) · [Solo-Paket](solo-install.md) · [Umzug, Teamprofil und Updates](team-upgrade.md)

Ein Container enthält Server, Weboberfläche und eingebauten Runner. Er läuft als Benutzer `node` (nicht root); alle Daten
liegen im Volume unter `/data`. Voraussetzung: Docker mit Compose (v2.20 oder neuer).

Wie weit Agents an Zugangsdaten kommen und wie man Server und Agents trennt: [sicherheit.md](sicherheit.md).

Beim lokalen Image-Bau legt BuildKit die entpackten Entwicklungsabhängigkeiten und die Zwischenprodukte in einem temporären Arbeitsspeicher-Dateisystem ab. Der Bau benötigt daher ausreichend RAM. Der Speicher wird nach dem Build-Schritt wieder freigegeben. Nach dem Abruf der Pakete laufen Installation und Kompilierung ohne Netzwerk. Das Image enthält die produktiven Abhängigkeiten, die gebaute Web-App und den Runner.

## Lokal

```bash
docker compose up -d --build        # oder: make docker && docker compose up -d
docker compose logs runlane        # beim ersten Start: Einrichtungs-Link
```

Oberfläche: <http://localhost:4317>. Den Einrichtungs-Link („Ersteinrichtung: …“) einmal öffnen und das Besitzerkonto
anlegen. Der Link steht auf der Standardausgabe (`docker compose logs`) und in der Datei `<Daten>/setup-link.txt` (Rechte 0600, im Container `/data/setup-link.txt`); sie wird nach der Einrichtung gelöscht. Im strukturierten Log steht nur der Hinweis „Einrichtung ausstehend“, nie das Token. Ein Neustart vor der Einrichtung erzeugt einen neuen Link. Der Port ist nur an `127.0.0.1` gebunden, also nicht aus dem Netz erreichbar.

Anderer Port: `RUNLANE_HOST_PORT=8099 docker compose up -d`.

## Erster Start und Agent-CLI

Öffne nach der Ersteinrichtung die Demo in der Projektübersicht. Für einen echten Code-Lauf brauchst du ein Repository, einen passenden Runner und eine Agent-CLI. Das Docker-Image enthält keine Agent-CLI. Ohne Docker kannst du mit Node ab 22.18 und der pnpm-Version aus `package.json` starten:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Melde Claude Code mit `claude auth login` oder Codex CLI mit `codex login` als Benutzer des Runners an. Den lokalen Anmeldestatus prüfst du mit `claude auth status` oder `codex login status`. Prüfe den Runner zusätzlich unter Agenten und System. Verknüpfe ein Test-Repository, lege eine kleine Code-Karte mit Akzeptanzkriterium an und verschiebe sie in die auslösende Spalte. Prüfe den Branch oder Pull Request vor dem Merge.

## Einstellungen

Als Umgebungsvariablen oder in einer Datei `.env` neben der Compose-Datei (nie committen). Compose reicht diese weiter:

| Variable | Zweck |
|---|---|
| `RUNLANE_HOST_PORT` | Port auf dem Rechner (nur lokal, Standard 4317) |
| `RUNLANE_PUBLIC_URL` | Adresse, unter der die Runlane aufgerufen wird; bei `https://` sind Cookies `Secure` (Name `__Host-runlane_session`) und der Server sendet HSTS. Nur Anfragen mit dieser Herkunft (`Origin`) dürfen schreiben |
| `RUNLANE_ALLOWED_ORIGINS` | Weitere erlaubte Herkünfte für den Browser, kommagetrennt, nur `http(s)://host[:port]` ohne Pfad (z. B. eine zweite Domain). Standard leer |
| `RUNLANE_MASTER_KEY` | Schlüssel des Tresors, sonst entsteht `/data/master.key`; auch als `RUNLANE_MASTER_KEY_FILE` oder mit `RUNLANE_REQUIRE_EXTERNAL_KEY=1` erzwungen |
| `RUNLANE_OWNER_EMAIL`, `RUNLANE_OWNER_PASSWORD` | Besitzerkonto beim ersten Start statt Einrichtungs-Link |
| `RUNLANE_SESSION_IDLE_MINUTES` | Leerlauf-Timeout der Sitzung in Minuten (Standard 480, erlaubt 5 bis 10080, `0` = aus); Aktivität verlängert, die Sitzung endet zusätzlich nach `RUNLANE_SESSION_HOURS` |
| `RUNLANE_LOG_LEVEL` | Log-Stufe: `fatal`, `error`, `warn`, `info` (Standard), `debug`, `trace`, `silent`; andere Werte verhindern den Start. Der alte Name `WERKBANK_LOG_LEVEL` gilt weiter als Alias |
| `RUNLANE_BACKUP` | `0` schaltet die tägliche Sicherung ab |
| `RUNLANE_BACKUP_POST_COMMAND` | Befehl nach jeder erfolgreichen automatischen Sicherung, der Ordner der Sicherung wird als letztes Argument angehängt (z. B. `/usr/local/bin/ship-backup`). Wird an Leerzeichen getrennt und ohne Shell gestartet: keine Anführungszeichen, Variablen oder Pipes; für Komplexeres ein Skript. Standard: leer |
| `RUNLANE_BACKUP_POST_TIMEOUT_SECONDS` | Zeitlimit des Befehls, danach wird er beendet (Standard 60, 1 bis 3600) |
| `RUNLANE_EMBEDDED_RUNNER` | Standard `0`. Nur für isolierte Testsysteme explizit mit `1` aktivieren |
| `RUNLANE_PROJECTS_ROOT` | Ordner auf dem Runner, dessen Git-Repositories der Import-Assistent findet (auch beim Remote-Runner setzen) |
| `RUNLANE_WORKTREE_DAYS` | Nach so vielen Tagen ohne Lauf löscht der Runner einen Worktree, offene Änderungen bleiben als Commit im Branch (Standard 14, `0` = nie; auch beim Remote-Runner setzen) |
| `RUNLANE_RUNNER_MAX_GB` | Nur Runner. Obergrenze für den ganzen Datenordner des Runners in GB (Standard 0 = keine). Ist sie überschritten, räumt der Runner vor einem Lauf die ältesten fertigen Worktrees und dann ungenutzte Mirrors ab; reicht das nicht, endet der Lauf mit `runner_disk_low`. Siehe [Platz auf dem Runner](#platz-auf-dem-runner) |
| `RUNLANE_RUNNER_MIN_FREE_MB` | Nur Runner. Mindestens so viele MB müssen auf dem Datenträger des Datenordners frei sein, sonst wird erst aufgeräumt und dann der Lauf mit `runner_disk_low` abgelehnt (Standard 1024, `0` = keine Prüfung) |
| `RUNLANE_MIRROR_DAYS` | Nur Runner. Ein Mirror ohne Worktree und ohne nur lokal vorhandene Commits wird nach so vielen Tagen ohne Nutzung entfernt (Standard 60, `0` = nie) |
| `RUNLANE_AGENT_MEMORY_MAX_MB` | Nur Runner, optional. Speicherlimit je Agentenprozess (`systemd-run --user --scope -p MemoryMax=…`), nur Linux mit nutzbarem systemd; sonst Warnung im Lauf. Standard: aus |
| `RUNLANE_AGENT_CPU_NICE` | Nur Runner, optional. Nice-Wert 1 bis 19 für Agentenprozesse (`nice -n`); `0` oder leer = unverändert. Standard: aus |
| `RUNLANE_AGENT_NOFILE` | Nur Runner, optional. Obergrenze offener Dateien je Agentenprozess (`ulimit -n`). Standard: aus |
| `RUNLANE_CANCEL_TIMEOUT_SECONDS` | Nur Runner. Nach einem Abbruch beendet der Runner die Prozessgruppe des Agenten mit SIGKILL so lange wiederholt, bis sie weg ist; nach so vielen Sekunden meldet er `cancel_failed` (Standard 60) |
| `RUNLANE_WORKER_TOKEN_TTL_MINUTES` | Gültigkeit von Einmal-Worker-Tokens in Minuten (Standard 30, 5 bis 240; bei gebundenem Lauf höchstens `max_runtime_min` + 5) |
| `RUNLANE_TOKEN_MAX_DAYS` | Höchste Laufzeit neuer API-Tokens in Tagen (Standard 365, 1 bis 3650); der Standard für neue Tokens ist 90 Tage oder weniger, wenn dieser Wert kleiner ist |
| `RUNLANE_TOKEN_RATE_PER_MINUTE` | Anfragen je API-Token und Minute (Standard 600, `0` = aus); darüber Antwort 429 mit `Retry-After`, Zähler je Serverprozess |
| `RUNLANE_RUNNER_SELF_FENCE_SECONDS` | Nur Runner. Nach so vielen Sekunden ohne Serververbindung beendet der Runner seine Agenten selbst, die Arbeit bleibt lokal (Standard: die vom Server genannte Frist `RUNLANE_RUNNER_GRACE_MIN` + 30 s, bei älteren Servern 120, Mindestwert 10, ungültige Werte gelten als Standard; alter Name `WERKBANK_RUNNER_SELF_FENCE_SECONDS` bleibt Alias) |
| `RUNLANE_RUNNER_EVENT_CAP` | Nur Runner. Höchstzahl der Ereignisse, die ein Lauf im Ausgangspuffer behält (Standard 20000). Danach werden nur reine Ausgaben (Log, Nachricht, Werkzeugaufruf und -ergebnis) zusammengefasst („N Ereignisse ausgelassen“); Status, Kosten, Ergebnis und Ende gehen nie verloren. |
| `RUNLANE_RUNNER_OUTBOX_MAX_MB` | Nur Runner. Größe der Meldungen eines Laufs im Ausgangspuffer in MiB (Standard 16), gleiche Wirkung wie die Ereignis-Obergrenze. |
| `RUNLANE_PARKED_DAYS` | Tage, die ein Lauf auf eine Antwort oder Freigabe warten darf, bevor er endet (Standard 14, Bereich 1 bis 365, `0` = nie), siehe [Wartende Läufe](#wartende-läufe) |
| `RUNLANE_RETRY_MAX_ATTEMPTS` | Automatische Wiederholungen eines Laufs nach einem vorübergehenden Fehler (Standard 3, Bereich 0 bis 10, `0` = aus), siehe [Warteschlange und Wiederholung](#warteschlange-und-wiederholung) |
| `RUNLANE_RETRY_BASE_SECONDS` | Basis der Wartezeit zwischen Wiederholungen in Sekunden (Standard 30, Bereich 1 bis 900; Obergrenze der Wartezeit 15 Minuten) |
| `RUNLANE_RUNNER_GRACE_MIN` | Minuten, die ein nicht erreichbarer Runner seine Läufe behält (Standard 30, Bereich 2 bis 720). Nach 90 s steht nur der Hinweis „Verbindung verloren“ am Lauf, die Karte bleibt gesperrt; erst nach der Frist ist der Lauf verloren. Ein danach gemeldeter Erfolg desselben Runners zählt, solange kein Folgelauf existiert |

`RUNLANE_PORT`, `RUNLANE_HOST` und `RUNLANE_DATA` setzt das Image selbst; nicht ändern.

### Namen der Variablen

Alle Variablen heißen `RUNLANE_<NAME>`. Die bisherigen Namen `WERKBANK_<NAME>` gelten als veralteter Alias und bleiben mindestens zwei Nebenversionen gültig, bestehende Installationen laufen also unverändert weiter. Sind neuer und alter Name gleichzeitig gesetzt, gewinnt der neue; ein leerer neuer Wert gilt als nicht gesetzt. Der Server meldet beim Start jeden genutzten alten Namen einmal als Warnung (ohne den Wert). Auch Compose reicht beide Schreibweisen weiter. Agents sehen weder `RUNLANE_*` noch `WERKBANK_*`.

## Logs

Der Server schreibt eine JSON-Zeile je Ereignis auf stdout (`docker compose logs runlane`). Jede Zeile enthält `level`, `time`, `msg`; Zeilen zu einer Anfrage zusätzlich `reqId`. Fehler stehen als Objekt `err` (Typ, Meldung, Stacktrace) nur im Log, nie in der Antwort an den Browser.

- Request-ID: Jede Antwort trägt den Header `x-request-id`; Fehlerantworten enthalten dieselbe ID als `request_id` neben `error`. Wer einen Fehler meldet, nennt die ID, und du findest alle zugehörigen Zeilen mit `docker compose logs runlane | grep <ID>`. Eine vom Proxy gesetzte `x-request-id` wird übernommen, wenn sie `^[A-Za-z0-9._-]{8,64}$` entspricht, sonst erzeugt der Server eine neue.
- Schwärzung: Bekannte Schlüsselmuster, `Authorization`- und `Cookie`-Header, Felder wie `password`/`token`/`secret` und alle registrierten Geheimnisse werden vor dem Schreiben ersetzt (`[redacted]`). Das gilt auch für Agentenausgabe und Runner-Ereignisse, die in der Datenbank landen.
- Größe: Die Compose-Dateien setzen für jeden Dienst `json-file` mit `max-size: 10m` und `max-file: 5` (höchstens 50 MB je Dienst). Bei einem anderen Log-Treiber oder `docker run` setzt du die Grenzen selbst.
- Befehle `secrets`, `backup`, `restore` schreiben lesbaren Text auf stdout/stderr statt JSON.

## Master-Key

Ohne Vorgabe erzeugt die Runlane beim ersten Start `/data/master.key`. Ohne diesen Schlüssel sind gespeicherte
Zugangsdaten verloren. Separat sichern:

```bash
docker compose cp runlane:/data/master.key ./runlane-master.key
```

Alternativ den Schlüssel außerhalb des Volumes halten: `openssl rand -base64 32` erzeugen und **vor dem ersten
gespeicherten Geheimnis** als `RUNLANE_MASTER_KEY` setzen.

Schlüssel wechseln (Server vorher stoppen):

```bash
docker compose stop runlane
docker compose run --rm runlane node apps/server/src/main.ts secrets rotate
docker compose start runlane
```

Kommt der Schlüssel aus der Umgebung, zusätzlich `-e RUNLANE_MASTER_KEY_NEW=…` an `run` übergeben und danach
`RUNLANE_MASTER_KEY` auf den neuen Wert setzen.

## Geheimnisse aus Dateien

Jede geheime Variable gibt es zusätzlich als `<NAME>_FILE` (Konvention von Docker- und Kubernetes-Secrets): der Wert ist der Pfad einer Datei, deren Inhalt als Geheimnis gelesen wird. Das gilt für `RUNLANE_MASTER_KEY`, `RUNLANE_MASTER_KEY_NEW`, `RUNLANE_OIDC_CLIENT_SECRET`, `RUNLANE_METRICS_TOKEN`, `RUNLANE_OWNER_PASSWORD`, `RUNLANE_SETUP_TOKEN` und `RUNLANE_RUNNER_TOKEN` (Runner); `RUNLANE_<NAME>_FILE` bleibt Alias.

- Die Datei muss eine normale Datei sein (kein Ordner), höchstens 64 KiB groß und nicht leer. Gelesen wird UTF-8, ein abschließender Zeilenumbruch entfällt.
- `NAME` und `NAME_FILE` gleichzeitig sind ein Startfehler; ebenso eine fehlende oder unlesbare Datei. Die Meldung nennt nie den Inhalt.
- Ist die Datei für Gruppe oder andere lesbar, warnt der Server beim Start (kein Abbruch). Rechte auf `0400` oder `0600` setzen; bei Compose mit `mode: 0400` am Secret.
- Ein Beispiel mit Docker-Secrets steht in `docker-compose.secrets.example.yml`.

Der Schlüssel des Tresors hat drei Betriebsarten: aus `RUNLANE_MASTER_KEY`, aus `RUNLANE_MASTER_KEY_FILE` oder, wenn beides fehlt oder leer ist, aus `master.key` neben der Datenbank (dabei warnt der Server, dass der Schlüssel neben den Daten liegt). Mit `RUNLANE_REQUIRE_EXTERNAL_KEY=1` (Standard `0`) verweigert der Server den Start ohne externen Schlüssel.

Das Besitzerpasswort aus `RUNLANE_OWNER_PASSWORD` oder `_FILE` wird nur beim ersten Start gebraucht. Ist es danach noch gesetzt, warnt der Server bei jedem Start; entfernen.

## Worker-Betriebsprofil

Umgebungsvariablen von [`deploy/enterprise/worker.sh`](../deploy/enterprise/worker.sh) und [`worker-reap.sh`](../deploy/enterprise/worker-reap.sh) (Einmal-Worker, siehe [Enterprise](enterprise.md#einmal-runner)). Sie gehören dem Skript, nicht dem Server.

| Variable | Bedeutung |
|---|---|
| `RUNLANE_NETWORK` | Pflicht. Eigenes Docker-Netz (nie `host`/`bridge`); bei HTTPS-Server `--internal` oder Proxy |
| `RUNLANE_SERVER` | Pflicht. Server-URL (`https://`; `http://` nur im internen Netz) |
| `RUNLANE_WORKER_IMAGE` | Pflicht. Freigegebenes Worker-Image |
| `RUNLANE_WORKER_TOKEN_FILE` | Pflicht. Datei mit dem Einmal-Token, Rechte 0600/0400 |
| `RUNLANE_WORKER_PROXY` | Allowlist-Proxy (`http://host:3128`, ohne Zugangsdaten); wird als `HTTPS_PROXY`/`HTTP_PROXY` an den Worker gereicht |
| `RUNLANE_WORKER_ALLOW_OPEN_EGRESS` | `1` erlaubt HTTPS ohne `--internal`-Netz und ohne Proxy (Egress wird anderswo begrenzt); Warnung bei jedem Start. Standard `0`: Abbruch |
| `RUNLANE_WORKER_AGENT_AUTH_FILE` | Datei mit Agent-Anmeldedaten (0600/0400), schreibgeschützt nach `/run/secrets/runlane_agent_auth` |
| `RUNLANE_WORKER_RUN_ID` | Lauf-ID für Containername und Label (`[A-Za-z0-9_.-]`, höchstens 64 Zeichen); ohne Angabe Zufallsname |
| `RUNLANE_WORKER_MAX_MINUTES` | Wall-Clock-Limit des Workers (Standard 65 = `max_runtime_min` 60 + 5) |
| `RUNLANE_WORKER_TMPFS_MB` | Größe von `/work` (Standard 1024) |
| `RUNLANE_WORKER_MEMORY_MB` | Speicherlimit (Standard tmpfs + 256 + 1024); tmpfs zählt dagegen, Werte unter tmpfs + 256 + 256 werden abgelehnt |
| `RUNLANE_WORKER_CPUS` | CPU-Limit (Standard 2) |
| `RUNLANE_WORKER_NOFILE` | `nofile`-Limit (Standard 4096) |
| `RUNLANE_WORKER_STOP_TIMEOUT` | `--stop-timeout` in Sekunden (Standard 30) |
| `RUNLANE_WORKER_MAX_SECONDS` | Ersetzt das Minutenlimit (nur für Tests) |
| `RUNLANE_WORKER_REAP_GRACE_MINUTES` | `worker-reap.sh`: Zuschlag auf das Limit (Standard 5) |
| `RUNLANE_WORKER_REAP_MAX_AGE_SECONDS` | `worker-reap.sh`: ersetzt Limit und Zuschlag (nur für Tests) |

## Sichern und Wiederherstellen

Die Runlane sichert täglich Datenbank, Anhänge und Plugins nach `/data/backups` (7 Stände; `RUNLANE_BACKUP=0`
schaltet das ab). `repos/` und `worktrees/` sind nicht enthalten, der Master-Key auch nicht (siehe oben).

```bash
# Sofort sichern (--with-key nimmt den Schlüssel mit; dann geschützt aufbewahren)
docker compose exec runlane node apps/server/src/main.ts backup

# Sicherungen aus dem Volume holen: das Volume allein schützt nicht vor dessen Verlust
docker compose cp runlane:/data/backups ./runlane-backups

# Eine Sicherung aus dem Volume zurückspielen (Name wie auto-20261212-030000Z)
docker compose stop runlane
docker compose run --rm runlane node apps/server/src/main.ts restore <name>
# Vor dem Neustart den Abgleich weiter unten abschließen.
```

Die bisherigen Daten bleiben dabei in einem Ordner `before-restore-…` im Volume. Für eine Sicherung von außerhalb
(z. B. auf einem neuen Server) den Ordner einhängen:

```bash
docker compose run --rm -v "$PWD/runlane-backups/<name>:/import:ro" runlane \
  node apps/server/src/main.ts restore /import
```

Der Container liest als UID 1000; der Ordner muss für diese UID lesbar sein.

### Abgleich nach dem Zurückspielen

Nach jedem `restore` bleiben der Serverstart und damit die Zusteller gesperrt. Auch externe Runner, Release-Dienste und den bisherigen Server angehalten lassen. Das Datenvolume und den zum Sicherungsstand passenden Tresorschlüssel verwenden. Den neueren Datenstand und die Protokolle der Zielsysteme getrennt aufbewahren.

```bash
docker compose run --rm -T runlane node apps/server/src/main.ts recovery inspect > pruefung.json
```

Der Bericht enthält Kennungen offener Vorgänge und lokal belegter späterer Wirkungen. Die Liste kann Lücken haben, etwa bei verlorenem Datenvolume. Den gesamten Zeitraum von der Sicherung bis zum Stillstand mit den Zielsystemen abgleichen. Jede Nachricht, jeder Merge und jeder Lauf müssen einzeln geklärt sein. Weiterhin unklare Vorgänge gesperrt lassen.

1. In `pruefung.json` die Belegnummer für diesen Zeitraum unter `checked_through` eintragen. Zu jedem Eintrag einen eigenen Beleg unter `reference` angeben. Zulässig sind 6 bis 120 Buchstaben oder Ziffern sowie Punkt, Unterstrich, Schrägstrich und Bindestrich. Keine Zugangsdaten eintragen.
2. Unter `outcome` jeweils `confirmed` für eine nachgewiesene Wirkung, `withhold` für eine weiter gesperrte Wirkung oder `not_sent` für eine nachweislich ausgebliebene Zustellung wählen. Nur der letzte Fall darf eine erneute Zustellung erlauben. Bei späteren lokalen Belegen ist er gesperrt. Unsichere Merge- und Laufbelege erfordern weiterhin die fachliche Prüfung.
3. Kennungen, Reihenfolge, `restore` und `inventory` unverändert lassen. Die Datei für UID 1000 lesbar einhängen. Die Bestätigung prüft Vollständigkeit, Datenstand und Schlüssel. Die Prüfung beim Ziel ist Aufgabe des Betreibers.

```bash
docker compose run --rm -T -v "$PWD/pruefung.json:/pruefung.json:ro" runlane node apps/server/src/main.ts recovery confirm /pruefung.json
# Erst nach erfolgreicher Bestätigung starten.
docker compose start runlane
```

Für den Betrieb direkt aus dem Quellcode die gleichen `node apps/server/src/main.ts recovery`-Befehle im Projektverzeichnis mit demselben `RUNLANE_DATA` ausführen. Bei Fehlern den Server gestoppt lassen, die Belege prüfen und einen neuen Bericht erstellen. Pausierte Regeln bleiben pausiert. Erst nach Kontrolle von `/ready`, Projektregeln und laufenden Kosten die benötigten Aufträge gezielt freigeben.

### Schema-Version und Downgrade-Schutz

Jede Sicherung trägt im `manifest.json` die `schema_version` (Zeitstempel der neuesten angewandten Migration). `restore` verweigert eine Sicherung, deren Schema neuer ist als der laufende Code, und ändert nichts. Nur im Ausnahmefall, wenn die Folgen bekannt sind, erzwingt `restore --force-newer <name>` die Wiederherstellung; der Server startet danach trotzdem nicht, solange er älter ist. Der Server verweigert außerdem den Start (Exit-Code 1) auf einer Datenbank, die eine neuere Version angelegt hat. Rückweg: [Aktualisieren und zurückkehren](upgrade.md#rückweg-nach-einem-update). Ältere Sicherungen ohne `schema_version` werden angenommen; die Prüfung der Datenbank beim Wiederherstellen greift trotzdem.

### Automatische Sicherung an ein externes Ziel

`RUNLANE_BACKUP_POST_COMMAND` kopiert jede neue automatische Sicherung an einen Ort außerhalb des Volumes (rsync, rclone, Objektspeicher). Der Befehl läuft ohne Shell mit Zeitlimit (`RUNLANE_BACKUP_POST_TIMEOUT_SECONDS`). Ausgabe und Pfad stehen nie im Log, nur Programmname und Ergebnis (`failed`, `timeout`).

Ein Fehlschlag der Sicherung oder des Befehls wird sichtbar als: Kennzahlen `runlane_backup_failed` und `runlane_backup_hook_failed` (1 = fehlgeschlagen, Regel `RunlaneBackupFailed` in `deploy/enterprise/alerts.yml`), Hinweis „Sicherung fehlgeschlagen“ in der Diagnose, Audit-Eintrag `backup.failed` bzw. `backup.hook_failed` und eine Benachrichtigung über die eingestellten Kanäle (wenn „Lauf fehlgeschlagen“ aktiv ist; einmal je Störung, nicht stündlich). Die Anzeige verschwindet nach der nächsten erfolgreichen Sicherung bzw. dem nächsten erfolgreichen Befehl; sie wird im Speicher gehalten und beim Neustart zurückgesetzt.

Verschlüsselung: Der Server verschlüsselt Sicherungen selbst nicht (Ordner mit Datenbank, keine neue Abhängigkeit für ein Archivformat). Verschlüsselt und signiert wird im Befehl oder mit `deploy/enterprise/backup.sh` ([Externe Sicherung](enterprise.md#externe-sicherung-und-wiederanlauf)). Bis dahin liegt die automatische Sicherung unverschlüsselt (Rechte 0700/0600) im Volume; das ist eine bekannte Lücke.

## Aktualisieren

```bash
git pull
docker compose up -d --build
```

Datenbank-Migrationen laufen beim Start. Vorher die Versionen festhalten, Automatik pausieren und extern sichern. Für einen Rückweg den früheren Stand mit seiner vorherigen Sicherung und dem passenden Schlüssel starten. `docker compose down` behält die Daten, `down -v` **löscht** sie.

## VPS mit Domain und TLS

1. DNS-Eintrag (A bzw. AAAA) der Domain auf den Server zeigen lassen; Ports 80 und 443 freigeben.
2. Repository klonen, `.env` anlegen: `RUNLANE_DOMAIN=runlane.example.org`
3. Starten:

```bash
docker compose -f docker-compose.vps.yml up -d --build
docker compose -f docker-compose.vps.yml logs runlane    # Einrichtungs-Link (Standardausgabe)
```

Caddy holt das Zertifikat selbst; die Runlane ist nur über Caddy erreichbar. Die mitgelieferte `deploy/Caddyfile` reicht `/metrics` nicht ins Internet weiter (Antwort 404); Prometheus liest die Kennzahlen im internen Netz direkt vom Dienst. HSTS setzt die Runlane selbst, in Caddy nicht doppelt eintragen. Alle Befehle oben brauchen auf dem Server
`-f docker-compose.vps.yml`. Das Konto sofort nach dem ersten Start anlegen.

## Tailscale

Zugriff vom Handy ohne öffentlichen Port: lokal starten (`docker-compose.yml`) und auf demselben Rechner mit Tailscale

```bash
tailscale serve --bg 4317
tailscale serve status
```

Dann in `.env` die angezeigte Adresse eintragen, z. B. `RUNLANE_PUBLIC_URL=https://rechner.dein-netz.ts.net`, und
`docker compose up -d` ausführen. HTTPS-Zertifikate müssen im Tailnet aktiviert sein
([Doku zu `tailscale serve`](https://tailscale.com/docs/reference/tailscale-cli/serve)). Anmelden dann über die
Tailscale-Adresse: Mit `https://` als öffentlicher Adresse sind die Cookies `Secure`.

Läuft Tailscale selbst als Container, ist `localhost` dort nicht der Rechner; dann als Ziel
`http://host.docker.internal:4317` verwenden (Docker Desktop, hier nicht getestet).

## Runner auf einem anderen Rechner

Ein Runner braucht Node ab 22.18. Die passende Datei `runlane-runner.mjs` und das Linux-Einrichtungsskript
stehen unter **Einstellungen → Runner** zum Download bereit. Die Datei läuft ohne Checkout oder `node_modules`.
Beim Arbeiten im Quellcode erzeugt `pnpm --filter @runlane/runner build` dieselbe Datei unter `apps/runner/dist`.

### Linux · getrenntes Konto einrichten

1. Lasse den eingebauten Runner deaktiviert. Schütze den Datenordner des Servers und weitere private Speicherorte
   über ihre Eigentümer und Berechtigungen. Datenbanken, Schlüssel und Backups gehören in private Verzeichnisse.
2. Führe das heruntergeladene Skript als Administrator aus. Übergebe als ersten Pfad den Datenordner des Servers
   und danach weitere private Verzeichnisse, etwa Ablagen für Sicherungen oder fremde Projekte. Auf einem separaten
   Worker-Host gib die dort vorhandenen, zu schützenden Verzeichnisse an (beispielsweise `/root`).

   ```bash
   sudo bash runner-account.sh /var/lib/runlane-server /var/backups/runlane
   sudo install -o runlane-runner -g runlane-runner -m 644 runlane-runner.mjs /var/lib/runlane-runner/
   sudo -iu runlane-runner
   export XDG_RUNTIME_DIR=/run/user/$(id -u)
   cd "$HOME"
   node runlane-runner.mjs runner install --server https://runlane.example.org
   ```

3. Bestätige den angezeigten Gerätecode unter **Einstellungen → Runner** für das gewünschte Projekt. Der Code
   ist fünf Minuten gültig. Für einen Server auf demselben Rechner ist auch `http://localhost:4317` möglich.
4. Lege nur freigegebene lokale Git-Repositories in `$HOME/projects` ab. `git` und die Agent-CLI müssen dem
   Runner-Konto zur Verfügung stehen. Melde Claude Code oder Codex CLI unter diesem Konto an, wenn du echte
   Agentenläufe startest. Der lokale Test prüft Git ohne Anmeldung beim Modellanbieter.

Der Zugang ist 30 Tage gültig. `runner install --re-pair --server …` koppelt neu und widerruft den vorigen Zugang.
`node runlane-runner.mjs runner unpair` widerruft den Zugang und stoppt den Dienst. In der Web-App kannst du den
Zugang jederzeit widerrufen. Startet der Dienst nach der Kopplung nicht, führe `runner install` erneut aus.

Die Installation speichert den Zugang mit Dateirechten `0600` unter `~/.config/runlane-runner/credential`.
Das Programm liegt unter `~/.local/share/runlane-runner/runlane-runner.mjs`. Prüfe den Dienst und sein Protokoll
mit `systemctl --user status runlane-runner` und `journalctl --user -u runlane-runner -f`. Der Dienst übernimmt
`PATH` und Node-Pfad bei der Installation. Eigene Variablen kannst du unter `~/.config/runlane-runner/env` eintragen.
`--data` wählt einen Arbeitsordner im Home des Runner-Kontos und `--no-start` lässt den Dienst zunächst ausgeschaltet.

Für einen bestehenden Runner-Zugang nutze `runner install --manual-token --server …`. Das Terminal fragt das Token
verdeckt ab. Diese Variante setzt eine bereits eingerichtete Isolation voraus.

### Windows

Für Solo die [Runner-Einrichtung](solo-install.md#runner-verbinden) im Windows-Paket öffnen. Für einen separaten
Rechner richtet [`deploy/windows/install-runner.ps1`](../deploy/windows/install-runner.ps1) nach Administratorfreigabe
ein getrenntes Konto und eine Aufgabe für den Systemstart ein. Übergib einen privaten Ordner, dessen Inhalt das
Runner-Konto nicht lesen darf. Bestätige den Gerätecode im Projekt. Die Abnahme mit echtem Windows-Systemstart und
Agentenlauf steht aus.

```powershell
powershell -ExecutionPolicy Bypass -File install-runner.ps1 -Server https://runlane.example.org -Program .\runlane-runner.mjs -PrivateDirectory C:\Runlane-Private
```

### Web-Terminal

Mit `--display web-terminal` (oder `RUNLANE_DISPLAY=web-terminal`, bei `install` in
`~/.config/runlane-runner/env`) läuft Claude Code interaktiv und ist in der Lauf-Ansicht zu sehen und zu übernehmen.
Dafür braucht der Runner das Paket `@lydell/node-pty`; neben die Programmdatei legen:

```bash
cd ~/.local/share/runlane-runner && npm install @lydell/node-pty@1.2.0-beta.18
```

Ohne das Paket laufen die Läufe ohne Terminal und sagen das im Protokoll.

### Aktualisieren

Ist der Runner älter als der Server, meldet er beim Verbinden „Der Runner ist veraltet“ (auch im Server-Log) und arbeitet
weiter. Dann neu bauen und `install` erneut aufrufen (Token bleibt erhalten).

## Server und Agents trennen

Das [getrennte Linux-Konto](#linux--getrenntes-konto-einrichten) eignet sich für Server und Agenten auf einem Rechner.
Für höhere Anforderungen setze einen separaten Worker-Host oder einen Container mit einem eigenen Netzwerk ein.
Der Worker erhält weder Server-Volumes noch einen Docker-Socket. Das Skript `deploy/enterprise/worker.sh` startet
je Container einen Auftrag. Es liest den kurzlebigen Einmal-Token aus einer
Datei (`RUNLANE_WORKER_TOKEN_FILE`), siehe [Einmal-Runner](enterprise.md#einmal-runner).

Prüfe vom Runner-Konto aus, dass Datenbank, Schlüssel und fremde Arbeitsordner unlesbar sind und `docker ps` sowie
`sudo -n true` scheitern. Bei vorhandenen Agenten-Zugängen muss dieser Nachweis auf dem jeweiligen Rechner erfolgen.
WSL benötigt systemd, deaktivierte Windows-Interop und abgehängte Windows-Laufwerke für den getrennten Dienst.
Die Betriebssystemgrenzen sind in den [Sicherheitshinweisen](sicherheit.md#abhilfe-server-und-agents-trennen) erläutert.

## Container-Härtung

Beide Compose-Dateien starten den Server mit schreibgeschütztem Wurzeldateisystem (`read_only`), `no-new-privileges`, `cap_drop: ALL` und Ressourcengrenzen. Beschreibbar sind nur das Datenvolumen `/data` sowie zwei `tmpfs`-Einhängungen: `/tmp` und `/home/node` (Download-Caches von pnpm/Plugins; gehen beim Neustart verloren). Schreibzugriffe auf `/app` oder `/etc` scheitern absichtlich. Caddy (VPS) läuft gleich gehärtet, mit `cap_add: NET_BIND_SERVICE` für Port 80/443; Zertifikate und Konfiguration liegen in den Volumes `caddy_data` und `caddy_config`.

| Variable | Standard | Wirkung |
|---|---|---|
| `RUNLANE_SERVER_MEM_LIMIT` | `2g` | Speichergrenze des Servers |
| `RUNLANE_SERVER_CPUS` | `2.0` | CPU-Grenze des Servers |
| `RUNLANE_SERVER_PIDS_LIMIT` | `512` | Höchstzahl Prozesse (Agent-Läufe im eingebauten Runner brauchen Spielraum) |
| `RUNLANE_SERVER_TMP_SIZE` / `RUNLANE_SERVER_HOME_SIZE` | `512m` / `256m` | Größe der `tmpfs`-Einhängungen |
| `RUNLANE_CADDY_MEM_LIMIT` / `RUNLANE_CADDY_CPUS` / `RUNLANE_CADDY_PIDS_LIMIT` | `512m` / `1.0` / `256` | Grenzen für Caddy |

Das Basis-Image und das Caddy-Image sind per Digest gepinnt (Dependabot aktualisiert beide wöchentlich); die pnpm-Version im Image wird gegen eine feste Prüfsumme geprüft. Bei einem OOM-Abbruch `RUNLANE_SERVER_MEM_LIMIT` erhöhen.

## Aufbewahrung

Der Server löscht von sich aus nur abgelaufene Sitzungen, abgelaufene Ereignis-Merker (Stripe 90 Tage, Webhook-Entwürfe 180 Tage) und die Protokolle unten mit Standardfrist. Alle anderen Fristen sind Opt-in (in Tagen, `0` oder leer = aus); die Diagnose meldet `retention_missing`, solange keine Frist gesetzt ist und die Datenbank größer als 1 GiB ist oder `run_events` mehr als eine Million Zeilen hat.

| Variable | Wirkung |
|---|---|
| `RUNLANE_RETENTION_RUN_EVENTS_DAYS` | Löscht Laufereignisse beendeter Läufe, die älter sind. Ereignisse laufender Läufe bleiben. |
| `RUNLANE_RETENTION_CARD_EVENTS_DAYS` | Löscht Karten-Verlaufseinträge, die älter sind. |
| `RUNLANE_RETENTION_RUNS_DAYS` | Löscht beendete Läufe (erfolgreich, fehlgeschlagen, abgebrochen, Zeitüberschreitung), die älter sind, samt ihren Ereignissen. Läufe von Karten, die offen sind (nicht archiviert und nicht in einer Spalte „Fertig“), bleiben. |
| `RUNLANE_AUDIT_RETENTION_DAYS` | Löscht ältere Audit-Ereignisse (bestehende Variable). |
| `RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR` | Jede zu löschende Audit-Charge wird vorher als JSONL (Rechte 0600, geschwärzt) dorthin geschrieben. Scheitert das, wird nichts gelöscht. Im Container einen beschreibbaren Pfad (Datenvolume) wählen. |
| `RUNLANE_RETENTION_ORPHAN_ATTACHMENTS` | `1`: Dateien in `<Daten>/attachments` ohne Datenbankzeile (älter als 24 Stunden) und Zeilen ohne Datei werden gelöscht. Ohne die Variable werden sie nur gezählt. Zum Inhalt des Ordners siehe [Anhänge](#anhänge). |
| `RUNLANE_RETENTION_NOTIFICATIONS_DAYS` | Zustellprotokoll der Benachrichtigungen (Standard 30, `0` = nie löschen): gesendete Einträge nach dieser Frist, fehlgeschlagene und aufgegebene nach der dreifachen Frist (90 Tage). Nicht abgeschlossene Einträge bleiben. Anders als bei den übrigen Tabellen ist diese Frist standardmäßig an, weil das Protokoll sonst unbegrenzt wächst. |
| `RUNLANE_RETENTION_SYNC_RUNS_DAYS` | Abgleichprotokoll (Standard 30, `0` = nie löschen): abgeschlossene Abgleichläufe nach dieser Frist, gelöste Konflikte nach der dreifachen Frist (90 Tage). Offene Konflikte und laufende Läufe bleiben. Die Läufe enthalten nur Zähler und Codes, keine Inhalte; bei Standard 30 Tagen bleibt genug Verlauf für die Fehlersuche, ohne dass die Tabelle bei häufigen Abgleichen unbegrenzt wächst. |
| `RUNLANE_RETENTION_PLUGIN_CALLS_DAYS` | Aufrufprotokolle der Plugins (`<Daten>/logs/plugin-calls/<Lauf>.jsonl`, Standard 30, `0` = nie nach Alter löschen). Sie enthalten Werkzeugeingaben wie Empfänger und Mailtexte, deshalb ist die Frist an. Protokolle gelöschter Läufe und Projekte werden immer entfernt. |
| `RUNLANE_RETENTION_VACUUM` | `1`: nach großen Löschungen (ab 10 000 Zeilen) `VACUUM`. Das sperrt die Datenbank während der Dauer; Standard aus. |

Ein Durchlauf läuft nach dem Start und dann alle 24 Stunden im Serverprozess, löscht in Batches zu 1000 Zeilen mit kurzer Pause und hört nach fünf Minuten auf (der Rest folgt im nächsten Durchlauf). Nach großen Löschungen wird die WAL-Datei gekürzt. Jeder Durchlauf mit Löschungen schreibt das Audit-Ereignis `retention.pruned` mit Zahlen je Tabelle. Fehler stehen als Fehlerobjekt im Log.

Probelauf: `POST /api/retention/preview` (nur Besitzer) zählt je Tabelle, was ein Durchlauf löschen würde, und löscht nichts. Metriken (mit `RUNLANE_METRICS_TOKEN`): `runlane_retention_last_run_timestamp_seconds` und `runlane_retention_deleted_total{table="…"}` (feste Tabellennamen). Sicherungen und Anbieterdaten sind nicht betroffen.

## Benachrichtigungen: Zustellung und Wiederholung

Jede Benachrichtigung (Freigabe nötig, Rückfrage, Lauf fertig oder fehlgeschlagen, Ablaufwarnung, Betriebsmeldung wie „Sicherung fehlgeschlagen“) wird je Kanal (Push, ntfy, E-Mail) zuerst als Zeile der Tabelle `notification_deliveries` angelegt und dann gesendet. Die Zeile enthält nur feste Werte: Kanal, Ereignisart, Zustand, Zahl der Versuche, nächster Versuch, einen festen Fehlercode und die IDs von Karte, Lauf und Freigabe. Sie enthält keine Nachrichtentexte, Adressen, Themen oder Tokens; der Text wird bei jedem Versuch aus den IDs neu aufgebaut.

- **Vorübergehende Fehler** (Server nicht erreichbar, HTTP 5xx, HTTP 429, vorübergehende SMTP-Fehler) werden wiederholt, standardmäßig fünfmal nach dem ersten Versuch: nach 30 Sekunden, 2 Minuten, 10 Minuten, 1 Stunde und 6 Stunden, jeweils mit ±20 % Streuung (Jitter). Nach dem letzten Versuch ist der Zustand `dead` (Dead-Letter).
- **Dauerhafte Fehler** (andere HTTP-4xx-Antworten, ungültige oder nicht zulässige Zieladresse, Kanal nicht vollständig eingerichtet oder inzwischen ausgeschaltet, SMTP-5xx, Karte nicht mehr vorhanden) werden nicht wiederholt: Zustand `failed`.
- **Neustartsicher:** Der Zeitgeber im Serverprozess (alle 15 Sekunden und beim Start) holt fällige Zeilen aus der Datenbank; ein Neustart verliert keine Wiederholung. Push an mehrere Geräte wird bei einer Wiederholung an alle Geräte erneut gesendet.
- **Sichtbar:** Unter Einstellungen > Benachrichtigungen zeigt „Zustellung“ (nur Besitzer) die Zahl der gesendeten und fehlgeschlagenen Nachrichten der letzten 24 Stunden, die jüngsten Probleme mit Fehlercode und „Erneut versuchen“ für `failed` und `dead`. Die Diagnose meldet `notifications_failed` (mit Anzahl, `notificationsFailed24h`), solange es solche Einträge in den letzten 24 Stunden gibt. Beim Wechsel zu `dead` entsteht das Audit-Ereignis `notification.dead` (Kanal, Ereignisart, Code, Versuche, keine Inhalte); eine erneute Zustellung durch den Besitzer `notification.retried`.
- Die **Testnachricht** („Testnachricht senden“) wird direkt gesendet und nicht protokolliert; die Antwort zeigt dort den Grund.
- Routen (nur Besitzer, nur Browser-Sitzung): `GET /api/notifications/deliveries`, `POST /api/notifications/deliveries/:id/retry`.

| Variable | Standard | Wirkung |
|---|---|---|
| `RUNLANE_NOTIFY_MAX_ATTEMPTS` | `5` | Wiederholungen nach dem ersten Versuch (0 bis 10); `0` = keine Wiederholung, ein vorübergehender Fehler endet sofort als `dead`. Über 5 wiederholt sich der letzte Abstand. |
| `RUNLANE_ISSUE_SYNC_ENGINE` | `1` | Der Issue-Abgleich läuft über den Sync-Motor (Konnektor `git-issues`); beim ersten Start einmalige Übernahme des Zustands. `0`: alter Dienst (veraltet), siehe [git-issues](sync/git-issues.md) |
| `RUNLANE_SYNC_MAX_PARALLEL` | `2` | Abgleichläufe (Pull, Board-Erkennung), die gleichzeitig laufen (1 bis 16); je Link und je Quelle höchstens einer, siehe [Abgleich-Motor](sync/motor.md) |
| `RUNLANE_SYNC_PROBE_SECONDS` | `10` | Abstand in Sekunden (5 bis 3600), in dem Quellen auf Änderungen geprüft werden; `0` = aus (dann nur Zeitplan, Webhooks und von Hand), siehe [Sofort-Abgleich](sync/motor.md#sofort-abgleich) |
| `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS` | `5` | Versuche (1 bis 20), eine ausgehende Abgleichänderung zu senden, bevor sie als Dead-Letter liegen bleibt (Diagnosehinweis `sync_failing`); Wiederholung mit Backoff, siehe [Abgleich-Motor](sync/motor.md) |
| `RUNLANE_NOTIFY_RETRY_BASE_SECONDS` | `30` | Erster Abstand in Sekunden (1 bis 3600); die weiteren Abstände sind das 4-, 20-, 120- und 720-Fache. |
| `RUNLANE_RETENTION_NOTIFICATIONS_DAYS` | `30` | Aufbewahrung des Zustellprotokolls, siehe [Aufbewahrung](#aufbewahrung). |
| `RUNLANE_RETENTION_SYNC_RUNS_DAYS` | `30` | Aufbewahrung des Abgleichprotokolls, siehe [Aufbewahrung](#aufbewahrung). |

## Kennzahlen und Alarme

`/metrics` (Prometheus-Textformat) gibt es nur mit `RUNLANE_METRICS_TOKEN` (mindestens 32 Zeichen, `Authorization: Bearer …`) und nur im internen Netz; das Caddyfile antwortet 404. Labels sind feste Aufzählungen (`status`, `table`, `method`, `code_class`, `route` als Routenmuster wie `/api/cards/:id`, unbekannte Pfade als `unmatched`); nie Projektnamen, Texte, E-Mail-Adressen oder IDs. Die Zahl der HTTP-Zeitreihen ist auf 600 begrenzt (weitere zählen unter `route="other"`).

| Kennzahl | Art | Bedeutung |
|---|---|---|
| `runlane_disk_free_bytes`, `runlane_disk_total_bytes` | gauge | freier und gesamter Platz des Datenträgers mit dem Datenverzeichnis |
| `runlane_database_size_bytes` | gauge | Datenbankdatei plus WAL |
| `runlane_queue_oldest_age_seconds` | gauge | Alter des ältesten fälligen wartenden Laufs (0 = keiner; Wiederholungs-Wartezeit zählt nicht) |
| `runlane_queue_length{status}` | gauge | Läufe je offenem Zustand (`queued`, `claimed`, `preparing`, `running`, `awaiting_approval`, `needs_input`) |
| `runlane_runs_finished_total{status}` | counter | beendete Läufe (`succeeded`, `failed`, `cancelled`, `timed_out`); aus der Datenbank, die Aufbewahrung kann den Wert senken (Prometheus wertet das als Neustart) |
| `runlane_sync_runs_total{connector,kind,status}` | counter | Abgleichläufe seit dem Start (`kind`: `pull`, `push`, `discover`; `status`: `succeeded`, `failed`); `connector` ist der Name des Konnektors, nie ein Board oder Link |
| `runlane_sync_push_total{connector,result}` | counter | ausgehende Abgleichänderungen seit dem Start (`result`: `applied`, `conflict`, `rejected`, `retry`, `dead`) |
| `runlane_sync_push_dead` | gauge | Änderungen, die nach allen Versuchen als Dead-Letter liegen (`RUNLANE_SYNC_PUSH_MAX_ATTEMPTS`); sie lösen den Hinweis `sync_failing` aus |
| `runlane_sync_conflicts_open` | gauge | offene Abgleichkonflikte |
| `runlane_sync_link_last_success_age_seconds` | gauge | Alter des ältesten letzten erfolgreichen Laufs über alle Links (nur der Höchstwert, keine Link-Labels; 0 = noch kein Lauf) |
| `runlane_sync_webhooks_total{result}` | counter | Webhook-Aufrufe für den Abgleich seit dem Start (`result`: `accepted`, `replay`, `throttled`, `rejected`, `not_found`); keine Link-Labels, siehe [Webhooks](sync/webhooks.md) |
| `runlane_http_requests_total{method,route,code_class}` | counter | HTTP-Anfragen |
| `runlane_http_request_duration_seconds{…}` | histogram | Latenz, Buckets 5 ms bis 10 s |
| `runlane_process_resident_memory_bytes`, `runlane_process_heap_used_bytes`, `runlane_process_cpu_seconds_total` | gauge/counter | Prozess |
| `runlane_event_loop_delay_p99_seconds`, `runlane_event_loop_delay_max_seconds` | gauge | Verzögerung der Ereignisschleife seit dem letzten Abruf |

Dazu die bisherigen Kennzahlen (`runlane_queued_runs`, `runlane_runners_online`, Sicherung, Aufbewahrung, Budget). Alarmregeln: `deploy/enterprise/alerts.yml` (Platte knapp/kritisch, Warteschlange älter als 15 Minuten, Fehlerrate über 30 %, 5xx-Rate über 5 %, p95 über 2,5 s, Datenbank wächst über 1 GiB am Tag, Ereignisschleife über 0,5 s, dazu die Abgleich-Regeln, siehe [Abgleich mit anderen Systemen](#abgleich-mit-anderen-systemen)). Schwellen stehen als Kommentare in der Datei und sind Ausgangswerte.

```yaml
scrape_configs:
  - job_name: runlane
    metrics_path: /metrics
    authorization: { type: Bearer, credentials_file: /etc/prometheus/runlane-token }
    static_configs: [{ targets: ['runlane:4317'] }]
rule_files: [alerts.yml]
```

## Abgleich mit anderen Systemen

Überblick und Einrichtung: [Sync](sync/README.md). Hier steht, was der Betrieb braucht.

**Variablen** (alle optional; Tabellen oben):

| Variable | Standard | Wirkung |
|---|---|---|
| `RUNLANE_SYNC_MAX_PARALLEL` | `2` | gleichzeitige Abgleichläufe (1 bis 16) |
| `RUNLANE_SYNC_PROBE_SECONDS` | `10` | Abstand in Sekunden (5 bis 3600), in dem Quellen auf Änderungen geprüft werden; `0` = aus (dann nur Zeitplan, Webhooks und von Hand), siehe [Sofort-Abgleich](sync/motor.md#sofort-abgleich) |
| `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS` | `5` | Versuche je ausgehender Änderung bis zum Dead-Letter (1 bis 20) |
| `RUNLANE_RETENTION_SYNC_RUNS_DAYS` | `30` | Aufbewahrung der Läufe, gelöste Konflikte dreifach; `0` = nie |
| `RUNLANE_ISSUE_SYNC_ENGINE` | `1` | `0`: Issue-Abgleich über den alten Dienst (veraltet), siehe [Aktualisieren](upgrade.md#issue-abgleich-auf-dem-sync-motor) |
| `RUNLANE_E2E_FAKE_SYNC` | ungesetzt | **nur Tests:** registriert den Test-Konnektor `fake` und eine Testroute (setzt nur `playwright.config.ts`); im Betrieb nie setzen |
| `RUNLANE_LOAD_FAKE_SYNC` | ungesetzt | **nur Lasttest** (`pnpm load:test --sync`): registriert erfundene Konnektoren `load-a`, …; im Betrieb nie setzen |

Weitere Einstellungen gibt es nicht: Zeitplan, Verhalten bei neuen Boards und Konfiguration liegen an der Quelle, Richtung, Zuordnung und Konfliktregel am Link. Zugangsdaten stehen im Tresor (Verbindungen), nie in der Quelle.

**Kennzahlen** (Tabelle in [Kennzahlen und Alarme](#kennzahlen-und-alarme)): `runlane_sync_runs_total`, `runlane_sync_push_total`, `runlane_sync_push_dead`, `runlane_sync_conflicts_open`, `runlane_sync_link_last_success_age_seconds`, `runlane_sync_webhooks_total`. Alle Labels sind fest (Konnektor, Art, Ergebnis); keine Board-, Link- oder Projektnamen.

**Diagnose** (Systemdiagnose, auch im Export als Hinweiscode):

| Hinweis | Bedeutung und Maßnahme |
|---|---|
| `sync_failing` | Eine Quelle oder ein Link steht im Zustand `error` oder eine ausgehende Änderung ist ein Dead-Letter. Fehlercode an Quelle/Link ansehen (`unauthorized`: Token prüfen; `invalid_config`; `not_found`; `push_rejected`), dann den Lauf starten; ein erfolgreicher manueller Lauf setzt den Link zurück. Der Hinweis löst einmal den festen Alarm über die Benachrichtigungskanäle aus. |
| `sync_conflicts_open` | Es gibt offene Konflikte (Konfliktregel `manual`). In der Projekt-Oberfläche auflösen oder die Regel ändern. |
| `sync_webhook_rejected` | Mindestens 20 Webhook-Aufrufe mit falscher Signatur in 24 Stunden: falsches Geheimnis im anderen System oder Ausprobieren. Geheimnis des Links erneuern. |

**Alarmregeln** in `deploy/enterprise/alerts.yml`: `RunlaneSyncFailing` (Läufe schlagen fehl, keiner gelingt), `RunlaneSyncStale` (ein Link seit über 24 Stunden ohne Erfolg; nur sinnvoll, wenn alle Links einen Zeitplan haben), `RunlaneSyncConflictsOpen` (über 25 offene Konflikte seit sechs Stunden), `RunlaneSyncPushDead` (Dead-Letter vorhanden).

**Aufbewahrung und Platz.** Die Tabellen `sync_runs` und `sync_conflicts` werden durch `RUNLANE_RETENTION_SYNC_RUNS_DAYS` bereinigt; `sync_items` (eine Zeile je abgeglichenem Element, nur IDs, Versionen und Hashes) und `sync_outbox` wachsen mit der Zahl der Elemente und werden mit dem Link, der Quelle oder dem Projekt gelöscht. Der Abgleich von `git-files` hält einen Bare-Mirror je Repository unter `<Datenordner>/sync/git-files` (Platz einplanen; der Mirror kann jederzeit neu aufgebaut werden). Ein erster Import großer Boards legt viele Karten auf einmal an: Läufe in ruhigen Zeiten starten (siehe Lasttest unten).

**Webhooks** brauchen eine von außen erreichbare `RUNLANE_PUBLIC_URL`; sie lösen nur einen Pull aus ([Webhooks](sync/webhooks.md)).

## Lasttest

`pnpm load:test` (Skript `scripts/load-test.mjs`, nur Node-Bordmittel) startet eine eigene Server-Instanz auf einem freien Port mit temporärem Datenverzeichnis (nie 4317, 4318, 4390, 4400), füllt sie mit einem synthetischen Datensatz und fährt parallele Clients mit einer Mischung aus Board laden, Karten- und Laufliste mit Cursor, Karte öffnen, Kommentar schreiben, Karte verschieben und offener Ereignisverbindung (SSE). Gemessen werden je Anfrageart Latenz (p50, p95, p99), Fehlerrate, Durchsatz und der Speicher des Servers (RSS, aus `/metrics`, sonst `/proc`).

```bash
flock /tmp/flutter-build.lock pnpm load:test                    # Standard: 10000 Karten, 100000 Ereignisse, 50 Clients, 60 s
flock /tmp/flutter-build.lock pnpm load:test --soak 900         # Dauerlauf, Speicherverlauf beachten
flock /tmp/flutter-build.lock pnpm load:test --cards 1000 --events 5000 --clients 10 --duration 20 --restart
```

Mit `--sync` kommt ein Abgleich-Szenario dazu: erfundene Test-Konnektoren (nur im Lasttest registriert, `RUNLANE_LOAD_FAKE_SYNC`) mit `--sync-sources` (3) Quellen × `--sync-boards` (5) Boards × `--sync-items` (1000) erfundenen Elementen. Das Skript verbindet jedes Board mit einem eigenen neuen Projekt und führt alle Links in Wellen aus, während die Board-Last läuft (vor jeder weiteren Welle ändert `--sync-change` Prozent der Elemente von außen, Standard 5). Der Bericht nennt die Dauer je Lauf (p50, p95, max), den ersten Vollimport und die Latenz von Board und Karte öffnen mit und ohne laufende Welle. Die Wellen sind auf 30 Läufe je Minute begrenzt (Ratenbegrenzung der Lauf-Route). Fehlgeschlagene Läufe stehen als Warnung im Bericht. Seit E-55 verarbeitet der Motor je 20 Elemente pro Transaktion mit Pausen dazwischen; Messung auf der Entwicklungsmaschine: Board-p95 während einer Importwelle 498 ms (vorher 6036 ms), Maximum 1058 ms (vorher 9619 ms).

Parameter: `--cards`, `--events`, `--runs`, `--projects`, `--members`, `--clients`, `--duration`, `--soak`, `--think-ms`, `--out` (Standard `./load-out`, nicht versioniert), `--p95-ms` (Standard 1000), `--error-rate` (Standard 0,01), `--strict`, `--restart`, `--self-test`. Das Skript schreibt `load-report.json` und `load-report.md`. Die Sperre `flock` ist Pflicht, damit der Lauf andere Last nicht verfälscht und nicht von ihr verfälscht wird. Beim Ende und bei SIGINT/SIGTERM beendet das Skript seinen Server und löscht das temporäre Verzeichnis.

- **Schwellen sind Warnungen:** p95 lesender Anfragen über 1 s und Fehlerrate über 1 % stehen als Hinweis im Bericht, der Exit-Code bleibt 0; mit `--strict` ist er 1.
- **`--restart`:** beendet den Server mitten in der Last mit SIGKILL, startet ihn neu und prüft `/ready`, dass vor dem Kill bestätigte Kommentare (201) noch existieren und dass keine Läufe ohne Runner im Zustand `running` bleiben (Sweep). Ein Fehler hier ergibt immer Exit-Code 1.
- **Nachts in der CI:** `nightly.yml` führt den Lauf mit den Standardwerten aus; Artefakt `nightly-load`.
- **Keine Kapazitätsaussage:** Die Zahlen sind eine synthetische Messung dieser Maschine zu diesem Zeitpunkt (mit erfundenen Daten, ohne echte Agentenläufe). Sie versprechen nichts für andere Hardware, Daten oder Nutzung; sie dienen dem Vergleich vor und nach Änderungen und dem Erkennen von Speicherwachstum.

## Anhänge

Anhänge liegen als Dateien unter `<Daten>/attachments` (Dateiname ist die ID, Rechte 0600), dazu je Datei eine Zeile in der Tabelle `attachments` (Pfad, Größe, SHA-256). Dort liegen die **Dateien der Karten** (höchstens 10 MB je Datei, 20 je Karte, siehe [API](api/cards.md#anhänge)) und die **Änderungen eines Code-Laufs** (je Lauf höchstens 2 MB, vom Runner hochgeladen). Beim Löschen alter Läufe (`RUNLANE_RETENTION_RUNS_DAYS`) gehen die Dateien der Läufe mit; Anhänge bleiben, bis sie oder das Projekt gelöscht werden. Unter **System** steht der belegte Platz je Projekt. Ein Reverse Proxy vor Runlane muss Anfragen bis 10 MB durchlassen.

- Löschen: Die Aufbewahrung zählt verwaiste Dateien und Zeilen, `RUNLANE_RETENTION_ORPHAN_ATTACHMENTS=1` löscht sie (siehe [Aufbewahrung](#aufbewahrung)); das Löschen eines Projekts entfernt dessen Anhangsdateien ([Datenfluss](datenfluss.md#löschwege)).
- Sicherung: Der Ordner ist Teil der Sicherung.
- Virenprüfung ist Sache des Betreibers (Scanner auf dem Datenvolume oder der Sicherung). Runlane bringt keinen Scanner mit.

## Zeitzonen und Sommerzeit

Jeder Zeitplan hat seine eigene Zeitzone (IANA-Name, etwa `Europe/Berlin`). Ohne Angabe gilt die Einstellung `timezone` der Instanz (`modules/schedule.ts`). Die Zeitzone des Prozesses (`TZ`) beeinflusst Zeitpläne nicht, nur Zeitstempel in Logs und Meldungen. Das Image setzt `TZ` nicht (Standard UTC, `tzdata` ist im Basis-Image `node:22-bookworm-slim` enthalten); wer lokale Zeiten in Logs will, setzt es selbst, etwa `TZ=Europe/Berlin` in der `.env` bzw. unter `environment:` in Compose.

Verhalten bei Zeitumstellung (Cron, Vixie-Regel der Bibliothek croner, durch Tests in `apps/server/src/schedule/cron.test.ts` belegt): Eine feste Uhrzeit, die im Frühjahr ausfällt (02:30 am Umstelltag), läuft einmal direkt nach der Lücke; eine Uhrzeit, die im Herbst doppelt vorkommt, läuft einmal. Stündliche Ausdrücke laufen im Herbst ohne Doppel- und ohne Auslassung. Tag 31 überspringt kürzere Monate, `29 2` läuft nur in Schaltjahren, `L` trifft das Monatsende.

## Gesundheit und Bereitschaft

- `GET /health` ist die reine Lebendprüfung (Datenbank antwortet) und öffentlich.
- `GET /ready` meldet, ob die Instanz Anfragen annehmen soll: HTTP 200 oder 503. Geprüft werden: Datenbank
  schreibbar, freier Plattenplatz im Datenverzeichnis, Migrationsstand und (bei aktivem Backup) das Alter der letzten
  automatischen Sicherung. Ein Backup älter als 36 Stunden ist nur eine Warnung und führt nicht zu 503.
- Ohne Anmeldung antwortet `/ready` nur mit `{"status":"ok"}` bzw. `{"status":"unavailable"}`. Die Einzelprüfungen mit
  Version und Revision sehen nur der Besitzer (Sitzung) oder ein Aufruf mit `Authorization: Bearer <RUNLANE_METRICS_TOKEN>`.
- Docker-`HEALTHCHECK` und die Compose-Dateien nutzen `/ready` mit 30 Sekunden Schonfrist (`start_period`).
- Schwellen: `RUNLANE_READY_MIN_FREE_MB` (Standard 500) und `RUNLANE_READY_MIN_FREE_PERCENT` (Standard 5); beide müssen
  erfüllt sein, `0` schaltet die jeweilige Grenze ab.

## Beenden und Einzelinstanz

- Bei `SIGTERM`/`SIGINT` (auch `docker compose stop`) beendet der Server geordnet: Er teilt keine neuen Läufe mehr zu, Läufe auf dem **eingebauten** Runner werden gestoppt, als `cancelled` mit Grund `interrupted_by_shutdown` abgeschlossen und als neuer Lauf wieder in die Warteschlange gestellt (ohne neuen Versuch, das Tageslimit pro Karte bleibt unberührt). Läufe externer Runner bleiben unberührt: Der Runner meldet sich nach dem Neustart wieder an. Live-Verbindungen der Oberfläche erhalten das Ereignis `shutdown` und werden geschlossen. Danach werden der WAL-Inhalt in die Datenbankdatei geschrieben, die Datenbank geschlossen und die Sperre entfernt.
- Zeitlimit: `RUNLANE_SHUTDOWN_TIMEOUT_SECONDS` (Standard 25, erlaubt 5 bis 120). Ist es überschritten, oder kommt ein zweites Signal, wird mit Meldung im Log hart beendet (Exit-Code 1). Die Compose-Dateien setzen `stop_grace_period: 35s` (Limit plus 10 Sekunden); wer das Limit erhöht, erhöht auch die Schonfrist.
- Pro Datenverzeichnis läuft genau ein Server. `serve` legt `<Datenordner>/server.lock` an (PID, Startzeit, Hash des Rechnernamens); zusätzlich prüft er, ob ein anderer Prozess die Datenbank geöffnet hat, damit auch ein zweiter Container auf demselben Volume erkannt wird. Ein zweiter Server startet nicht und nennt den Halter. Eine veraltete Sperre (Prozess beendet oder PID wiederverwendet) wird übernommen. `backup` und `restore` sind davon nicht betroffen.

## Nach einem Absturz des Runners

Stirbt ein Runner hart (SIGKILL, Stromausfall, Speichermangel), läuft der Agent in seiner eigenen Prozessgruppe weiter. Deshalb schreibt der Runner pro Lauf `<Datenordner>/runs/<Lauf-ID>/agent.pid` (JSON mit Prozessgruppe und Startzeit, Rechte 0600) und löscht die Datei beim normalen Ende. Beim nächsten Start, noch vor dem ersten Auftrag, prüft der Runner alle vorhandenen Dateien. Lebt die Gruppe noch und passt die Startzeit, beendet er sie (SIGTERM, nach 3 Sekunden SIGKILL) und vermerkt das im Log. Passt die Startzeit nicht, wird nur die Datei entfernt: ein später wiederverwendeter PID trifft nie einen fremden Prozess.

Die Startzeit steht nur unter Linux zur Verfügung (`/proc`). Auf macOS und Windows entfernt der Runner die Datei und warnt, wenn die Gruppe noch zu leben scheint, beendet aber nichts; solche Reste bitte von Hand beenden. Läufe im Terminalmodus (herdr, tmux, Web-Terminal) schreiben keine Datei.

Jeder Worktree hat außerdem eine Sperrdatei `<Datenordner>/locks/<Name>.lock` (Lauf, Prozess, Startzeit). Ein zweiter Lauf im selben Worktree, auch aus einem zweiten Runner-Prozess auf demselben Datenordner, scheitert mit einer klaren Meldung. Die Sperre eines toten Prozesses wird automatisch übernommen.

### Ausgangspuffer des Runners

Alles, was ein Lauf meldet, schreibt der Runner zusätzlich in die Datei `<Datenordner>/runs/<Lauf-ID>/outbox.jsonl` (Rechte 0600, eine JSON-Zeile je Nachricht mit `seq`, angehängt wird nur; Bestätigungen des Servers stehen als eigene Zeilen darin). Geschrieben und mit `fsync` gesichert wird in Gruppen, Ergebnis und Workspace sofort. Nach einem Neustart des Runners sendet er beim Verbinden alles erneut, was der Server nicht bestätigt hat; der Server speichert jede `seq` nur einmal. Ein Lauf, dessen Agent mit dem Runner starb, wird als fehlgeschlagen (`runner_restarted`) gemeldet, sein Agent wird nicht fortgesetzt. Die Datei wird gelöscht, sobald der Server das Ende des Laufs bestätigt hat. Dateien, die nach 7 Tagen noch unbestätigt sind, verwirft der Runner mit einer Warnung im Log.

Pro Lauf gilt eine Obergrenze (`RUNLANE_RUNNER_EVENT_CAP`, `RUNLANE_RUNNER_OUTBOX_MAX_MB`). Darüber fasst der Runner nur reine Ausgaben zusammen und meldet am Ende, wie viele es waren. Ist die Datei nicht beschreibbar (Platte voll, fehlende Rechte), beendet der Runner den Lauf mit `exit_reason=outbox_failed` statt ohne Schutz weiterzumachen; Meldungen und Ergebnis gehen weiter über die Verbindung. Bei einem harten Absturz können die Ausgaben der letzten Sekundenbruchteile fehlen.

### Platz auf dem Runner

Der Runner räumt alle sechs Stunden und beim Start auf: Worktrees ohne Lauf werden nach `RUNLANE_WORKTREE_DAYS` entfernt (offene Änderungen bleiben als Commit im Branch), Mirrors unter `<Datenordner>/repos` ohne Worktree und ohne Branch, der nur dort liegt, nach `RUNLANE_MIRROR_DAYS` ohne Nutzung. Für die übrigen Mirrors laufen `git pack-refs --all` und `git gc --auto`. Ein Weg im Protokoll, der dem Runner „gemergt“ oder „archiviert“ meldet, besteht nicht; die Altersregel genügt.

Vor jedem Lauf prüft der Runner den Platz. Ist `RUNLANE_RUNNER_MAX_GB` gesetzt und der Datenordner größer, oder sind weniger als `RUNLANE_RUNNER_MIN_FREE_MB` frei, entfernt er zuerst die ältesten fertigen Worktrees, dann ungenutzte Mirrors, nie etwas, das ein Lauf benutzt. Reicht das nicht, endet der Lauf sofort mit `exit_reason=runner_disk_low` und einer Meldung im Lauf, die Grenze und Ist-Wert nennt. Die Größe des Datenordners wird bei gesetzter Quote vor jedem Lauf neu gezählt; bei sehr vielen Dateien kostet das einige Sekunden.

### Ressourcen für Agenten

Auf einem normalen Runner (ohne Container) können Agentenprozesse begrenzt werden. Ohne die Variablen `RUNLANE_AGENT_MEMORY_MAX_MB`, `RUNLANE_AGENT_CPU_NICE` und `RUNLANE_AGENT_NOFILE` ändert sich nichts. Unter Linux startet der Runner den Agenten über `sh -c 'ulimit -n … ; exec nice -n … "$@"'` und, für das Speicherlimit, über `systemd-run --user --scope -p MemoryMax=…M`. Das Speicherlimit braucht eine laufende Benutzer-Instanz von systemd; fehlt `systemd-run` oder darf der Benutzer es nicht, erscheint eine Warnung im Lauf („wird nicht angewendet“), der Agent startet trotzdem, Nice und Dateilimit gelten weiter. Unter macOS gelten Nice und Dateilimit, unter Windows keines der drei. Ungültige Werte werden ignoriert und gemeldet. Für Container gelten stattdessen die Limits aus Compose (siehe [Container-Härtung](#container-härtung)).

### Abbruch wird bestätigt

Nach „Abbrechen“ beendet der Runner den Agenten und meldet „abgebrochen“ erst, wenn seine Prozessgruppe nachweislich weg ist. Läuft sie nach der Schonfrist noch, steht im Lauf die Warnung `cancel_pending`, und der Runner schickt SIGKILL an die Gruppe, mit wachsenden Pausen. Verschwindet sie nicht innerhalb von `RUNLANE_CANCEL_TIMEOUT_SECONDS`, endet der Lauf als fehlgeschlagen mit `exit_reason=cancel_failed`: Der Arbeitsordner bleibt gesperrt (kein zweiter Lauf, kein Aufräumen), der Runner schreibt die Prozessgruppe ins Log, und die Datei `agent.pid` bleibt liegen, damit der nächste Start sie erneut prüft. Dann den Prozess von Hand beenden (häufig ein Prozess im Zustand D, der auf Platte oder Netz wartet, oder ein Kindprozess mit `setsid` in eigener Gruppe, den die Gruppenprüfung nicht sieht).

## Kosten- und Umfangsgrenzen

Kosten-, Token-, Schritt- und Zeitgrenzen, Tagesbudget der Instanz und des Projekts: siehe [Kosten- und Umfangsgrenzen](enterprise.md#kosten--und-umfangsgrenzen). Die Instanzgrenzen stehen unter Einstellungen, Automatik; das Projektbudget in den Projekteinstellungen.

## Warteschlange und Wiederholung

**Reihenfolge.** Wartende Läufe werden nach Kartenpriorität (`hoch`, `mittel`, `niedrig`) vergeben, danach reihum über die Projekte und innerhalb eines Projekts der älteste zuerst. Ein Projekt mit vielen Karten verdrängt andere nicht: Die Reihe eines Projekts rückt um die Läufe weiter, die es schon bearbeitet. Je Projekt gilt weiter `max_parallel_runs`, dazu das globale Limit. Der Server liest je Zuteilung nur eine begrenzte Kandidatenliste (höchstens 50 Läufe je Projekt und Priorität, insgesamt 200) aus der Datenbank; die Zuteilung selbst ist ein einzelnes atomares Update, ein Lauf wird nie doppelt vergeben.

**Wiederholung.** Ein Lauf, der aus einem vorübergehenden Grund fehlschlägt (`runner_lost`, Netzwerkfehler, Drosselung durch den Anbieter), wird automatisch bis zu `RUNLANE_RETRY_MAX_ATTEMPTS`-mal (Standard 3) neu eingestellt. Die Wartezeit wächst exponentiell (`RUNLANE_RETRY_BASE_SECONDS` mal 2 hoch Versuch minus 1, mit etwa ±25 % Streuung, höchstens 15 Minuten); der früheste Start steht in der Datenbank und übersteht einen Neustart. Die Karte und der Lauf zeigen „Neuer Versuch ab …“. Endgültige Fehler werden nicht wiederholt: Fehler der Aufgabe selbst, überschrittene Grenzen (`budget_exceeded`, `tokens_exceeded`, `turns_exceeded`), `timed_out`, `parked_expired` und Abbrüche durch Personen. Das Tageslimit je Karte gilt auch für Wiederholungen: Ist es erreicht, bleibt der Lauf fehlgeschlagen und die Karte wird gemeldet. Mit `RUNLANE_RETRY_MAX_ATTEMPTS=0` gibt es keine automatische Wiederholung (vorher wurde ein verlorener Lauf einmal sofort wiederholt).

**Wiederholen nach Phase.** Scheitert ein Lauf, bevor Einrichtungsbefehl oder Agent gestartet sind (zum Beispiel beim Fetch), ist nachweislich nichts passiert: Er wird bis zu dreimal mit wachsender Wartezeit wiederholt und zählt nicht gegen das Tageslimit der Karte. Fehlende Pflichtwerkzeuge, fehlende Anmeldung oder ein unpassender Runner sind Konfigurationsfehler (`missing_tools`, `agent_login_missing`, `runner_configuration`): keine Wiederholung, keine ungeklärte externe Aktion. Meldet der Agent eine Nutzungsgrenze (`usage_limit`), startet der nächste Lauf nach der Rücksetzzeit von selbst, wenn der Agent keine Shell hatte; sonst prüfen Sie erst, ob etwas veröffentlicht wurde. Ältere Runner melden keine Phase; dann gilt wie bisher die Prüfung von Hand.

**Automatische Nacharbeit.** Schlägt nach dem Agentenlauf der Testbefehl fehl oder ist (nur mit `defaults.ci_repair`, Standard aus) die CI des Pull Requests rot, startet eine Nacharbeit mit der Testausgabe bzw. den Namen der fehlgeschlagenen Checks (als fremder Text). Höchstens `defaults.repair_rounds` in Folge (Standard 2, `0` = aus), bei CI höchstens einmal je Head-Commit, nur innerhalb von Karten-, Projekt- und Tagesbudget, wie jeder Lauf abbrechbar. Danach steht die Karte mit Kommentar und Ereignis `checks_failed` in der Prüfung. Automatische und von Menschen ausgelöste Nacharbeit zählen nicht gegen „Läufe je Karte und Tag“.

**Zielbranch abgleichen.** Vor jeder Nacharbeit mergt der Runner den aktuellen Zielbranch in den Karten-Branch (kein Rebase, kein Force). Bei Konflikten bekommt der Agent die Dateiliste. Bleiben sie ungelöst, endet der Lauf mit `merge_conflict`, nichts wird veröffentlicht, und der Stand liegt im Spiegel des Runners auf `runlane-rescue/…`.

**Automatische Prüfung.** Die Prüfkarte bekommt den veröffentlichten Head-Commit des Laufs, nur mit Lesewerkzeugen (ohne Shell, ohne Schreiben, ohne Veröffentlichung), dazu Basis, Head, Diffstat, Diff (groß: Datei `.runlane-review.diff`) und Testausgabe. Befunde (blocker, major, minor) erscheinen als Kommentar und Ereignis `review_result` in der geprüften Karte. Mit `defaults.review_rework: true` (Standard aus) startet bei blocker oder major genau eine Nacharbeit. Ohne veröffentlichten Commit oder mit einem anderen Ausführer als `claude-code` wird nur der Bericht geprüft.

**Akzeptanzkriterien.** Jeder Listenpunkt (sonst jede Zeile) der Akzeptanzkriterien ist ein Kriterium. Der Agent meldet dazu Status und Nachweis; nicht erfüllte oder unbeantwortete stehen als Kommentar und im Ereignis `criteria_result`. Der Kartentext wird nie geändert. `POST /api/cards/:id/criteria/suggest` startet einen nur lesenden Recherche-Lauf, dessen Vorschlag (`criteria_suggested`) ein Mensch übernimmt.

**Planaufgaben und Kostengrenze.** Ohne striktes Budget gilt für eine vergebene Planaufgabe die Obergrenze der Schätzung je Versuch als weiche Grenze: Der Lauf wird beendet, wenn die gemeldeten Kosten darüber liegen; der Anbieter garantiert das nicht. Projekt- und Tagesbudget gelten weiter. Das strikte Profil bleibt gesperrt, solange es nicht erzwungen werden kann. Meldet ein Lauf nur Tokens (sichtbare Terminals), werden die Kosten aus der Preistabelle geschätzt (Cache-Tokens zum Eingabepreis) und als geschätzt gekennzeichnet; ohne Preis für Ausführer und Modell bleiben sie unbekannt.

**Aufräumen.** Ist eine Karte erledigt (Spalte „Erledigt“, gemergt oder archiviert), entfernt der Runner ihre Worktrees innerhalb etwa einer Minute; offene Änderungen werden vorher auf dem Karten-Branch gesichert. Jeder Spiegel wird höchstens einmal pro Woche mit `git gc` gepflegt.

## Wartende Läufe

Ein Lauf, der auf eine Antwort (`needs_input`) oder eine Freigabe (`awaiting_approval`) wartet, belegt keinen Runner, hält aber die Karte besetzt. Nach `RUNLANE_PARKED_DAYS` Tagen (Standard 14, `0` = nie) beendet der Server ihn als `cancelled` mit dem Grund `parked_expired`: Eine offene Freigabe wird als `expired` geschlossen, die Karte erhält einen Hinweis, der Audit-Eintrag `run.parked_expired` entsteht, und die Benachrichtigung „Lauf fehlgeschlagen“ geht hinaus. Die Karte ist danach wieder frei und kann neu gestartet werden. Einen Tag vorher erscheint einmalig ein Hinweis auf der Karte und eine Benachrichtigung („Wartender Lauf läuft bald ab“). Die Frist beginnt mit dem Zeitpunkt, an dem der Lauf zu warten begann; sie steht in der Datenbank und übersteht einen Neustart. Geprüft wird im vorhandenen 10-Sekunden-Takt des Servers.

## Grenzen

- Das Image enthält `git`, aber noch keine Agent-CLI (z. B. `claude`). Code-Läufe mit Claude Code brauchen bis auf
  Weiteres einen Runner auf einem Rechner, auf dem `claude` angemeldet ist (siehe „Runner auf einem anderen Rechner“).
- Anfragelimits und der Schutz vor Fehlversuchen beim Anmelden zählen je Adresse. Hinter einem Reverse-Proxy muss `RUNLANE_TRUST_PROXY` (alter Name `WERKBANK_TRUST_PROXY`) dessen
  Adresse nennen (`docker-compose.vps.yml`: `uniquelocal`; Proxy bzw. `tailscale serve` auf demselben Rechner:
  `loopback`). Ist der Port auch ohne Proxy erreichbar, die Variable nur auf genau die Proxy-Adresse setzen. Der Server warnt einmalig im Log, wenn Anfragen `X-Forwarded-For` oder `Forwarded` tragen, die Variable aber fehlt.

  `loopback`). Ist der Port auch ohne Proxy erreichbar, die Variable nur auf genau die Proxy-Adresse setzen.

## Browser-Schutz: Herkunft und Cookie

- Schreibende Browser-Anfragen und der Terminal-WebSocket werden nur angenommen, wenn der `Origin`-Header zu `RUNLANE_PUBLIC_URL` oder zu `RUNLANE_ALLOWED_ORIGINS` passt; der `Host`-Header allein zählt nicht. Fehlt `Origin` bei einer Anfrage mit Sitzungs-Cookie, wird sie abgelehnt. Aufrufe mit `Authorization: Bearer ...` (API-, Runner-, Lauf-Token) sind davon ausgenommen.
- Ohne gesetzte `RUNLANE_PUBLIC_URL` (lokale Entwicklung) gilt für Loopback-Adressen weiter: gleiche Herkunft und gleicher Host. Wer die Runlane im Netz erreichbar macht, muss `RUNLANE_PUBLIC_URL` setzen.
- Bei `https://` heißt das Sitzungs-Cookie `__Host-runlane_session`. Ein Cookie `runlane_session` aus einem früheren Stand wird weiter akzeptiert und beim nächsten Anmelden gelöscht.

## Große Boards und Listengrenzen

- Eine Spalte mit mehr als 100 Karten zeigt zuerst 50; „Weitere 50 anzeigen“ blendet die nächsten ein. Das ist eine Darstellungsgrenze der Oberfläche, die Karten bleiben vollständig geladen und verschiebbar.
- Übersicht und Statusanzeigen lesen höchstens 5 Seiten à 200 Einträge (1000), die Freigabenliste höchstens 200 offene Freigaben. Ist die Grenze erreicht, weist die Oberfläche darauf hin („Es werden nur die neuesten N Einträge angezeigt“). Ältere Läufe erreichst du im Verlauf unter „Agenten“ über „Mehr laden“.
- Der Laufstatus auf Karten eines Boards stammt aus den neuesten 1000 Läufen des Projekts; Karten ohne Lauf in diesem Fenster zeigen keinen Status.
