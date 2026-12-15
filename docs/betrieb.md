# Betrieb

[English](en/operations.md) · [Fehlerhilfe](fehlerhilfe.md)

Ein Container enthält Server, Weboberfläche und eingebauten Runner. Er läuft als Benutzer `node` (nicht root); alle Daten
liegen im Volume unter `/data`. Voraussetzung: Docker mit Compose (v2.20 oder neuer).

Wie weit Agents an Zugangsdaten kommen und wie man Server und Agents trennt: [sicherheit.md](sicherheit.md).

## Lokal

```bash
docker compose up -d --build        # oder: make docker && docker compose up -d
docker compose logs werkbank        # beim ersten Start: Einrichtungs-Link
```

Oberfläche: <http://localhost:4317>. Den Einrichtungs-Link („Ersteinrichtung: …“) einmal öffnen und das Besitzerkonto
anlegen. Der Port ist nur an `127.0.0.1` gebunden, also nicht aus dem Netz erreichbar.

Anderer Port: `WERKBANK_HOST_PORT=8099 docker compose up -d`.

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
| `WERKBANK_HOST_PORT` | Port auf dem Rechner (nur lokal, Standard 4317) |
| `WERKBANK_PUBLIC_URL` | Adresse, unter der die Runlane aufgerufen wird; bei `https://` sind Cookies `Secure` |
| `WERKBANK_MASTER_KEY` | Schlüssel des Tresors, sonst entsteht `/data/master.key` |
| `WERKBANK_OWNER_EMAIL`, `WERKBANK_OWNER_PASSWORD` | Besitzerkonto beim ersten Start statt Einrichtungs-Link |
| `WERKBANK_LOG_LEVEL` | Standard `info` |
| `WERKBANK_BACKUP` | `0` schaltet die tägliche Sicherung ab |
| `WERKBANK_EMBEDDED_RUNNER` | Standard `0`. Nur für isolierte Testsysteme explizit mit `1` aktivieren |
| `WERKBANK_PROJECTS_ROOT` | Ordner auf dem Runner, dessen Git-Repositories der Import-Assistent findet (auch beim Remote-Runner setzen) |
| `WERKBANK_WORKTREE_DAYS` | Nach so vielen Tagen ohne Lauf löscht der Runner einen Worktree, offene Änderungen bleiben als Commit im Branch (Standard 14, `0` = nie; auch beim Remote-Runner setzen) |

`WERKBANK_PORT`, `WERKBANK_HOST` und `WERKBANK_DATA` setzt das Image selbst; nicht ändern.

## Master-Key

Ohne Vorgabe erzeugt die Runlane beim ersten Start `/data/master.key`. Ohne diesen Schlüssel sind gespeicherte
Zugangsdaten verloren. Separat sichern:

```bash
docker compose cp werkbank:/data/master.key ./werkbank-master.key
```

Alternativ den Schlüssel außerhalb des Volumes halten: `openssl rand -base64 32` erzeugen und **vor dem ersten
gespeicherten Geheimnis** als `WERKBANK_MASTER_KEY` setzen.

Schlüssel wechseln (Server vorher stoppen):

```bash
docker compose stop werkbank
docker compose run --rm werkbank node apps/server/src/main.ts secrets rotate
docker compose start werkbank
```

Kommt der Schlüssel aus der Umgebung, zusätzlich `-e WERKBANK_MASTER_KEY_NEW=…` an `run` übergeben und danach
`WERKBANK_MASTER_KEY` auf den neuen Wert setzen.

## Sichern und Wiederherstellen

Die Runlane sichert täglich Datenbank, Anhänge und Plugins nach `/data/backups` (7 Stände; `WERKBANK_BACKUP=0`
schaltet das ab). `repos/` und `worktrees/` sind nicht enthalten, der Master-Key auch nicht (siehe oben).

```bash
# Sofort sichern (--with-key nimmt den Schlüssel mit; dann geschützt aufbewahren)
docker compose exec werkbank node apps/server/src/main.ts backup

# Sicherungen aus dem Volume holen: das Volume allein schützt nicht vor dessen Verlust
docker compose cp werkbank:/data/backups ./werkbank-backups

# Eine Sicherung aus dem Volume zurückspielen (Name wie auto-20261212-030000Z)
docker compose stop werkbank
docker compose run --rm werkbank node apps/server/src/main.ts restore <name>
docker compose start werkbank
```

Die bisherigen Daten bleiben dabei in einem Ordner `before-restore-…` im Volume. Für eine Sicherung von außerhalb
(z. B. auf einem neuen Server) den Ordner einhängen:

```bash
docker compose run --rm -v "$PWD/werkbank-backups/<name>:/import:ro" werkbank \
  node apps/server/src/main.ts restore /import
```

Der Container liest als UID 1000; der Ordner muss für diese UID lesbar sein.

## Aktualisieren

```bash
git pull
docker compose up -d --build
```

Datenbank-Migrationen laufen beim Start. Vorher die Versionen festhalten, Automatik pausieren und extern sichern. Für einen Rückweg den früheren Stand mit seiner vorherigen Sicherung und dem passenden Schlüssel starten. `docker compose down` behält die Daten, `down -v` **löscht** sie.

## VPS mit Domain und TLS

1. DNS-Eintrag (A bzw. AAAA) der Domain auf den Server zeigen lassen; Ports 80 und 443 freigeben.
2. Repository klonen, `.env` anlegen: `WERKBANK_DOMAIN=werkbank.example.org`
3. Starten:

```bash
docker compose -f docker-compose.vps.yml up -d --build
docker compose -f docker-compose.vps.yml logs werkbank    # Einrichtungs-Link
```

Caddy holt das Zertifikat selbst; die Runlane ist nur über Caddy erreichbar. Alle Befehle oben brauchen auf dem Server
`-f docker-compose.vps.yml`. Das Konto sofort nach dem ersten Start anlegen.

## Tailscale

Zugriff vom Handy ohne öffentlichen Port: lokal starten (`docker-compose.yml`) und auf demselben Rechner mit Tailscale

```bash
tailscale serve --bg 4317
tailscale serve status
```

Dann in `.env` die angezeigte Adresse eintragen, z. B. `WERKBANK_PUBLIC_URL=https://rechner.dein-netz.ts.net`, und
`docker compose up -d` ausführen. HTTPS-Zertifikate müssen im Tailnet aktiviert sein
([Doku zu `tailscale serve`](https://tailscale.com/docs/reference/tailscale-cli/serve)). Anmelden dann über die
Tailscale-Adresse: Mit `https://` als öffentlicher Adresse sind die Cookies `Secure`.

Läuft Tailscale selbst als Container, ist `localhost` dort nicht der Rechner; dann als Ziel
`http://host.docker.internal:4317` verwenden (Docker Desktop, hier nicht getestet).

## Runner auf einem anderen Rechner

Ein Runner verbindet sich von sich aus mit dem Server und führt dort die Läufe aus, wo `git` und `claude` angemeldet
sind. Er braucht Node ab 22.18 und ein API-Token mit dem Recht „runner“; je Runner ein eigenes Token.

### Programm bauen

```bash
pnpm install
pnpm --filter @werkbank/runner build     # apps/runner/dist/werkbank-runner.mjs
```

Die eine Datei läuft ohne Repository und ohne `node_modules`. Auf den Zielrechner kopieren.

### Linux und WSL

```bash
node werkbank-runner.mjs runner install --server https://werkbank.example.org
```

Das Token wird abgefragt (oder kommt aus `WERKBANK_RUNNER_TOKEN`), nie als Argument. Weitere Optionen wie bei
`runner`: `--data`, `--max-parallel`, `--resource flutter-build=1`, `--label`. `--no-start` schreibt nur die Dateien.

| Datei | Inhalt |
|---|---|
| `~/.local/share/werkbank-runner/werkbank-runner.mjs` | Kopie des Programms |
| `~/.config/werkbank-runner/token` | Token, Rechte 600 |
| `~/.config/werkbank-runner/env` | optional, eigene Variablen (`NAME=wert`), selbst anlegen |
| `~/.config/systemd/user/werkbank-runner.service` | Dienst |

Der Dienst übernimmt den `PATH` der Installation und den Pfad zu `node`. Nach einem Wechsel der Node-Version oder neuen
Werkzeugen `install` erneut aufrufen. Variablen aus der Shell (z. B. `ANTHROPIC_API_KEY`) erbt er nicht.

```bash
systemctl --user status werkbank-runner
journalctl --user -u werkbank-runner -f
loginctl enable-linger                      # läuft auch ohne Anmeldung
```

Unter WSL muss systemd eingeschaltet sein (`/etc/wsl.conf`: `[boot]` und `systemd=true`, danach `wsl --shutdown`).
Der Runner läuft nur, solange die WSL-Distribution läuft.

Entfernen: `systemctl --user disable --now werkbank-runner`, dann die Dateien aus der Tabelle löschen.

### Windows

Ohne WSL: [`deploy/windows/install-runner.ps1`](../deploy/windows/install-runner.ps1) richtet eine Aufgabe ein, die bei
der Anmeldung startet. **Noch nicht auf Windows ausgeführt**; auch Code-Läufe mit `claude` sind dort ungetestet.
Empfohlen ist WSL.

```powershell
powershell -ExecutionPolicy Bypass -File install-runner.ps1 -Server https://werkbank.example.org -Program .\werkbank-runner.mjs
```

### Web-Terminal

Mit `--display web-terminal` (oder `WERKBANK_DISPLAY=web-terminal`, bei `install` in
`~/.config/werkbank-runner/env`) läuft Claude Code interaktiv und ist in der Lauf-Ansicht zu sehen und zu übernehmen.
Dafür braucht der Runner das Paket `@lydell/node-pty`; neben die Programmdatei legen:

```bash
cd ~/.local/share/werkbank-runner && npm install @lydell/node-pty@1.2.0-beta.18
```

Ohne das Paket laufen die Läufe ohne Terminal und sagen das im Protokoll.

### Aktualisieren

Ist der Runner älter als der Server, meldet er beim Verbinden „Der Runner ist veraltet“ (auch im Server-Log) und arbeitet
weiter. Dann neu bauen und `install` erneut aufrufen (Token bleibt erhalten).

## Server und Agents trennen

Empfohlen, sobald Code-Läufe auf demselben Rechner wie der Server laufen und im Tresor etwas Schützenswertes liegt
(warum: [sicherheit.md](sicherheit.md)). Der Server bleibt im Container, der Runner läuft unter einem eigenen Benutzer.
Das gilt für Linux mit Docker Engine (nicht rootless) und systemd. **So noch nicht auf einem echten Rechner
durchgespielt**; deshalb am Ende die Prüfung ausführen.

1. Eingebauten Runner abschalten: `WERKBANK_EMBEDDED_RUNNER=0` in die `.env` neben der Compose-Datei, dann
   `docker compose up -d`. Die `.env` mit `chmod 600 .env` schützen.
2. Benutzer für die Agents anlegen, **ohne** `sudo` und ohne Gruppe `docker`, und das eigene Home-Verzeichnis für andere
   sperren. Dort liegen sonst Checkout, `.env` und herauskopierte Schlüssel oder Sicherungen offen.

   ```bash
   sudo useradd --create-home --shell /bin/bash werkbank-agent
   sudo loginctl enable-linger werkbank-agent
   chmod 700 "$HOME"
   ```

3. Unter Einstellungen → „Runner“ ein Token erzeugen, das Programm bauen (siehe oben) und übergeben:

   ```bash
   pnpm --filter @werkbank/runner build
   sudo install -o werkbank-agent -g werkbank-agent -m 644 apps/runner/dist/werkbank-runner.mjs /home/werkbank-agent/
   ```

4. Als neuer Benutzer installieren. `node` (ab 22.18), `git` und `claude` müssen für ihn erreichbar sein (eine
   Installation in deinem Home, z. B. über nvm, ist es nicht), und `claude` muss unter diesem Benutzer angemeldet sein.

   ```bash
   sudo -iu werkbank-agent
   export XDG_RUNTIME_DIR=/run/user/$(id -u)   # für systemctl --user
   node werkbank-runner.mjs runner install --server http://localhost:4317
   ```

5. Prüfen. Alle drei Befehle müssen scheitern:

   ```bash
   sudo -u werkbank-agent cat /var/lib/docker/volumes/werkbank_data/_data/master.key
   sudo -u werkbank-agent docker ps
   sudo -u werkbank-agent sudo -n true
   ```

   Den ersten Pfad vorher als du selbst mit `sudo ls` bestätigen (bei Schlüssel aus `WERKBANK_MASTER_KEY` gibt es die
   Datei nicht; dann `werkbank.db` prüfen).

**WSL:** Ein zweiter Linux-Benutzer genügt dort vermutlich nicht. Über die Windows-Interop kann er Windows-Programme
starten, darunter `wsl.exe -u root`. Dann in `/etc/wsl.conf` `[interop]` `enabled=false` setzen (gilt für die ganze
Distribution) oder Server und Runner auf getrennte Rechner legen. Nicht geprüft.

Nachteil: Der Runner sieht deine lokalen Ordner nicht mehr. `WERKBANK_PROJECTS_ROOT` und
`~/.config/werkbank/hooks.json` gelten für den neuen Benutzer und brauchen Ordner, die er lesen bzw. beschreiben darf.

Was die Trennung **nicht** schützt, steht in [sicherheit.md](sicherheit.md#abhilfe-server-und-agents-trennen).

## Grenzen

- Das Image enthält `git`, aber noch keine Agent-CLI (z. B. `claude`). Code-Läufe mit Claude Code brauchen bis auf
  Weiteres einen Runner auf einem Rechner, auf dem `claude` angemeldet ist (siehe „Runner auf einem anderen Rechner“).
- Anfragelimits (z. B. beim Anmelden) zählen je Adresse. Hinter einem Reverse-Proxy muss `WERKBANK_TRUST_PROXY` dessen
  Adresse nennen (`docker-compose.vps.yml`: `uniquelocal`; Proxy bzw. `tailscale serve` auf demselben Rechner:
  `loopback`). Ist der Port auch ohne Proxy erreichbar, die Variable nur auf genau die Proxy-Adresse setzen.
