# Betrieb

[English](en/operations.md) · [Fehlerhilfe](fehlerhilfe.md) · [Solo-Paket](solo-install.md) · [Umzug, Teamprofil und Updates](team-upgrade.md)

Ein Container enthält Server, Weboberfläche und eingebauten Runner. Er läuft als Benutzer `node` (nicht root); alle Daten
liegen im Volume unter `/data`. Voraussetzung: Docker mit Compose (v2.20 oder neuer).

Wie weit Agents an Zugangsdaten kommen und wie man Server und Agents trennt: [sicherheit.md](sicherheit.md).

Beim lokalen Image-Bau legt BuildKit die entpackten Entwicklungsabhängigkeiten und die Zwischenprodukte in einem temporären Arbeitsspeicher-Dateisystem ab. Der Bau benötigt daher ausreichend RAM. Der Speicher wird nach dem Build-Schritt wieder freigegeben. Nach dem Abruf der Pakete laufen Installation und Kompilierung ohne Netzwerk. Das Image enthält die produktiven Abhängigkeiten, die gebaute Web-App und den Runner.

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

Ein Runner braucht Node ab 22.18. Die passende Datei `werkbank-runner.mjs` und das Linux-Einrichtungsskript
stehen unter **Einstellungen → Runner** zum Download bereit. Die Datei läuft ohne Checkout oder `node_modules`.
Beim Arbeiten im Quellcode erzeugt `pnpm --filter @werkbank/runner build` dieselbe Datei unter `apps/runner/dist`.

### Linux · getrenntes Konto einrichten

1. Lasse den eingebauten Runner deaktiviert. Schütze den Datenordner des Servers und weitere private Speicherorte
   über ihre Eigentümer und Berechtigungen. Datenbanken, Schlüssel und Backups gehören in private Verzeichnisse.
2. Führe das heruntergeladene Skript als Administrator aus. Übergebe als ersten Pfad den Datenordner des Servers
   und danach weitere private Verzeichnisse, etwa Ablagen für Sicherungen oder fremde Projekte. Auf einem separaten
   Worker-Host gib die dort vorhandenen, zu schützenden Verzeichnisse an (beispielsweise `/root`).

   ```bash
   sudo bash runner-account.sh /var/lib/runlane-server /var/backups/runlane
   sudo install -o runlane-runner -g runlane-runner -m 644 werkbank-runner.mjs /var/lib/runlane-runner/
   sudo -iu runlane-runner
   export XDG_RUNTIME_DIR=/run/user/$(id -u)
   cd "$HOME"
   node werkbank-runner.mjs runner install --server https://werkbank.example.org
   ```

3. Bestätige den angezeigten Gerätecode unter **Einstellungen → Runner** für das gewünschte Projekt. Der Code
   ist fünf Minuten gültig. Für einen Server auf demselben Rechner ist auch `http://localhost:4317` möglich.
4. Lege nur freigegebene lokale Git-Repositories in `$HOME/projects` ab. `git` und die Agent-CLI müssen dem
   Runner-Konto zur Verfügung stehen. Melde Claude Code oder Codex CLI unter diesem Konto an, wenn du echte
   Agentenläufe startest. Der lokale Test prüft Git ohne Anmeldung beim Modellanbieter.

Der Zugang ist 30 Tage gültig. `runner install --re-pair --server …` koppelt neu und widerruft den vorigen Zugang.
`node werkbank-runner.mjs runner unpair` widerruft den Zugang und stoppt den Dienst. In der Web-App kannst du den
Zugang jederzeit widerrufen. Startet der Dienst nach der Kopplung nicht, führe `runner install` erneut aus.

Die Installation speichert den Zugang mit Dateirechten `0600` unter `~/.config/werkbank-runner/credential`.
Das Programm liegt unter `~/.local/share/werkbank-runner/werkbank-runner.mjs`. Prüfe den Dienst und sein Protokoll
mit `systemctl --user status werkbank-runner` und `journalctl --user -u werkbank-runner -f`. Der Dienst übernimmt
`PATH` und Node-Pfad bei der Installation. Eigene Variablen kannst du unter `~/.config/werkbank-runner/env` eintragen.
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
powershell -ExecutionPolicy Bypass -File install-runner.ps1 -Server https://werkbank.example.org -Program .\werkbank-runner.mjs -PrivateDirectory C:\Runlane-Private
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

Das [getrennte Linux-Konto](#linux--getrenntes-konto-einrichten) eignet sich für Server und Agenten auf einem Rechner.
Für höhere Anforderungen setze einen separaten Worker-Host oder einen Container mit einem eigenen Netzwerk ein.
Der Worker erhält weder Server-Volumes noch einen Docker-Socket. Das Skript `deploy/enterprise/worker.sh` startet
je Container einen Auftrag. Es liest den kurzlebigen, projektgebundenen Zugang von der Standardeingabe.

Prüfe vom Runner-Konto aus, dass Datenbank, Schlüssel und fremde Arbeitsordner unlesbar sind und `docker ps` sowie
`sudo -n true` scheitern. Bei vorhandenen Agenten-Zugängen muss dieser Nachweis auf dem jeweiligen Rechner erfolgen.
WSL benötigt systemd, deaktivierte Windows-Interop und abgehängte Windows-Laufwerke für den getrennten Dienst.
Die Betriebssystemgrenzen sind in den [Sicherheitshinweisen](sicherheit.md#abhilfe-server-und-agents-trennen) erläutert.

## Grenzen

- Das Image enthält `git`, aber noch keine Agent-CLI (z. B. `claude`). Code-Läufe mit Claude Code brauchen bis auf
  Weiteres einen Runner auf einem Rechner, auf dem `claude` angemeldet ist (siehe „Runner auf einem anderen Rechner“).
- Anfragelimits (z. B. beim Anmelden) zählen je Adresse. Hinter einem Reverse-Proxy muss `WERKBANK_TRUST_PROXY` dessen
  Adresse nennen (`docker-compose.vps.yml`: `uniquelocal`; Proxy bzw. `tailscale serve` auf demselben Rechner:
  `loopback`). Ist der Port auch ohne Proxy erreichbar, die Variable nur auf genau die Proxy-Adresse setzen.
