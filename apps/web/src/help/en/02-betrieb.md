# Operations: local, server, Docker

Everything is described in more detail in `docs/en/operations.md` in the repository.

## Local with Docker

```bash
docker compose up -d --build
docker compose logs runlane
```

On the first start the log contains a line "Ersteinrichtung: …" (first-time setup). Open that link once. The interface is at `http://localhost:4317`, on this machine only. Other port: `RUNLANE_HOST_PORT=8099 docker compose up -d`.

**The image contains no agent CLI.** Code runs with Claude Code need a [runner](/help/runner) on a machine where Claude Code or Codex CLI is signed in for the runner user.

## Local without Docker

With Node 22.18 or later and pnpm, in the repository:

```bash
pnpm install
pnpm build
pnpm start
```

The built-in runner then uses `git` and `claude` of this machine.

## Server with a domain (VPS)

1. Point the DNS record of the domain at the server and open ports 80 and 443.
2. Clone the repository and add `RUNLANE_DOMAIN=runlane.example.org` to `.env`.
3. Start it and fetch the setup link:

```bash
docker compose -f docker-compose.vps.yml up -d --build
docker compose -f docker-compose.vps.yml logs runlane
```

Caddy gets the certificate itself. Create the account right away.

## Phone through Tailscale

Start locally and run `tailscale serve --bg 4317` on the same machine. Put the address shown into `.env` as `RUNLANE_PUBLIC_URL` and repeat `docker compose up -d`. Then sign in through that address.

## Important settings (environment variables)

| Variable | Purpose |
|---|---|
| `RUNLANE_PUBLIC_URL` | Address under which you open Runlane; with `https://` cookies are `Secure` |
| `RUNLANE_MASTER_KEY` | Key of the vault, otherwise `master.key` is created in the data folder |
| `RUNLANE_OWNER_EMAIL`, `RUNLANE_OWNER_PASSWORD` | Owner account on the first start instead of the setup link |
| `RUNLANE_BACKUP` | `0` switches the daily backup off |
| `RUNLANE_EMBEDDED_RUNNER` | Default `0`. Enable with `1` explicitly and only for isolated test systems |

## Key and backup

**Without the master key, stored credentials are lost.** Back it up separately:

```bash
docker compose cp runlane:/data/master.key ./runlane-master.key
```

Runlane backs up database, attachments and plugins daily to `/data/backups` (7 versions), without repositories, worktrees and master key. Back up now and restore:

```bash
docker compose exec runlane node apps/server/src/main.ts backup
docker compose stop runlane
docker compose run --rm runlane node apps/server/src/main.ts restore <name>
docker compose start runlane
```

## Retention

Only expired sessions and logs with a default period are deleted automatically: notifications and sync runs (30 days each) and plugin calls (`RUNLANE_RETENTION_PLUGIN_CALLS_DAYS`, 30 days). Run events, card history, finished runs and the audit log stay until you set a period in days: `RUNLANE_RETENTION_RUN_EVENTS_DAYS`, `RUNLANE_RETENTION_CARD_EVENTS_DAYS`, `RUNLANE_RETENTION_RUNS_DAYS`, `RUNLANE_AUDIT_RETENTION_DAYS`. Deleted data only comes back from a backup.

## Updating

`git pull`, then `docker compose up -d --build`. Back up first. `docker compose down` keeps the data, `down -v` **deletes** it. Rebuild and reinstall separate runners afterwards.

In [System](/system) you check the time of the backup, the runner and the reported notices. For Codex see [ChatGPT sign-in](/help/codex).
