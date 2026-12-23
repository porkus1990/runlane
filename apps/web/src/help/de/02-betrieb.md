# Betrieb: lokal, Server, Docker

Ausführlicher steht alles in `docs/betrieb.md` im Repository.

## Lokal mit Docker

```bash
docker compose up -d --build
docker compose logs runlane
```

Beim ersten Start steht im Log eine Zeile „Ersteinrichtung: …“. Diesen Link einmal öffnen. Die Oberfläche ist unter `http://localhost:4317` erreichbar, nur auf diesem Rechner. Anderer Port: `RUNLANE_HOST_PORT=8099 docker compose up -d`.

**Das Image enthält keine Agent-CLI.** Für Code-Läufe mit Claude Code braucht es einen [Runner](/help/runner) auf einem Rechner, auf dem Claude Code oder Codex CLI unter dem Runner-Benutzer angemeldet ist.

## Lokal ohne Docker

Mit Node ab 22.18 und pnpm, im Repository:

```bash
pnpm install
pnpm build
pnpm start
```

Der eingebaute Runner benutzt dann `git` und `claude` dieses Rechners.

## Server mit Domain (VPS)

1. DNS-Eintrag der Domain auf den Server zeigen lassen, Ports 80 und 443 freigeben.
2. Repository klonen und in `.env` die Zeile `RUNLANE_DOMAIN=runlane.example.org` eintragen.
3. Starten und den Einrichtungs-Link holen:

```bash
docker compose -f docker-compose.vps.yml up -d --build
docker compose -f docker-compose.vps.yml logs runlane
```

Caddy holt das Zertifikat selbst. Lege das Konto sofort an.

## Handy über Tailscale

Lokal starten und auf demselben Rechner `tailscale serve --bg 4317` ausführen. Die angezeigte Adresse als `RUNLANE_PUBLIC_URL` in `.env` eintragen und `docker compose up -d` wiederholen. Anmelden dann über diese Adresse.

## Wichtige Einstellungen (Umgebungsvariablen)

| Variable | Zweck |
|---|---|
| `RUNLANE_PUBLIC_URL` | Adresse, unter der du Runlane aufrufst; bei `https://` sind Cookies `Secure` |
| `RUNLANE_MASTER_KEY` | Schlüssel des Tresors, sonst entsteht `master.key` im Datenordner |
| `RUNLANE_OWNER_EMAIL`, `RUNLANE_OWNER_PASSWORD` | Besitzerkonto beim ersten Start statt Einrichtungs-Link |
| `RUNLANE_BACKUP` | `0` schaltet die tägliche Sicherung ab |
| `RUNLANE_EMBEDDED_RUNNER` | Standard `0`. Nur für isolierte Testsysteme explizit mit `1` aktivieren |

## Schlüssel und Sicherung

**Ohne den Master-Key sind gespeicherte Zugangsdaten verloren.** Sichere ihn getrennt:

```bash
docker compose cp runlane:/data/master.key ./runlane-master.key
```

Die Runlane sichert täglich Datenbank, Anhänge und Plugins nach `/data/backups` (7 Stände), ohne Repositories, Worktrees und Master-Key. Sofort sichern und zurückspielen:

```bash
docker compose exec runlane node apps/server/src/main.ts backup
docker compose stop runlane
docker compose run --rm runlane node apps/server/src/main.ts restore <name>
docker compose start runlane
```

## Aufbewahrung

Von selbst gelöscht werden nur abgelaufene Sitzungen und Protokolle mit Standardfrist: Benachrichtigungen und Abgleichläufe (je 30 Tage) sowie Plugin-Aufrufe (`RUNLANE_RETENTION_PLUGIN_CALLS_DAYS`, 30 Tage). Laufereignisse, Kartenverlauf, beendete Läufe und das Audit-Log bleiben, bis du eine Frist in Tagen setzt: `RUNLANE_RETENTION_RUN_EVENTS_DAYS`, `RUNLANE_RETENTION_CARD_EVENTS_DAYS`, `RUNLANE_RETENTION_RUNS_DAYS`, `RUNLANE_AUDIT_RETENTION_DAYS`. Gelöschtes kommt nur aus einer Sicherung zurück.

## Aktualisieren

`git pull`, dann `docker compose up -d --build`. Vorher sichern. `docker compose down` behält die Daten, `down -v` **löscht** sie. Entfernte Runner danach neu bauen und installieren.

Unter [System](/system) prüfst du den Zeitstempel der Sicherung, den Runner und die gemeldeten Hinweise. Für Codex siehe [ChatGPT-Anmeldung](/help/codex).
