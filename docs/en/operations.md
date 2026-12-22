# Operations

[Deutsch](../betrieb.md) · [Troubleshooting](troubleshooting.md) · [Upgrading](upgrade.md)

## Fresh Docker installation

Start in a checkout of this repository with Docker and Compose 2.20 or later:

```sh
docker compose up -d --build
docker compose logs werkbank
```

BuildKit uses a temporary memory-backed filesystem for the development dependencies and intermediate build products. Allow enough RAM for this step. After fetching packages, compilation and installation run offline. The runtime image includes production dependencies, the built web app and the runner.

Open the setup link from the local log and create the owner account. The default local address is `http://localhost:4317`, bound to loopback. To change the host port, set `WERKBANK_HOST_PORT` (for example 8099) before starting and use that port in your browser. Open Demo from the initial project view to explore with sample data. The image includes the server, UI and embedded runner, without LLM agent CLIs. Keep passwords, setup links and tokens private.

For TLS on a VPS, configure DNS, open ports 80 and 443 for Caddy and set `WERKBANK_DOMAIN` in the Compose environment. Use `docker compose -f docker-compose.vps.yml` in all commands. For private Tailscale access, point `tailscale serve --bg 4317` at the local port and use the resulting HTTPS URL for `WERKBANK_PUBLIC_URL`. When this URL is HTTPS, use it for sign-in so secure cookies work.

## Local CLI setup

Use Node 22.18 or later and the pnpm version listed in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

The embedded runner sees the server user's Git installation and agent CLIs. Install and sign in under the operating-system user that starts the runner. Use `claude auth login` and `claude auth status` for Claude Code or `codex login` and `codex login status` for Codex. Provider sign-in, a reachable runner and access to a model are separate. Hosted repository runs require a Git connection with the appropriate provider permissions. For your first Code card, link a test repository, add a small task with a clear acceptance criterion and move it into the run-triggering column. Review the branch or pull request and checks before merging.

## Separate runner

The embedded runner is disabled by default. Keep `WERKBANK_EMBEDDED_RUNNER=0`. Prefer a separate unprivileged user without sudo, Docker access or access to server files, or a separate machine. The runner connects to the server.

1. In Settings → Runners, generate a unique token.
2. Run `pnpm --filter @werkbank/runner build` in the checkout. Copy `apps/runner/dist/werkbank-runner.mjs` to the runner machine.
3. From that machine as the runner user, install the service on Linux or on WSL with systemd enabled:

   ```sh
   node werkbank-runner.mjs runner install --server https://werkbank.example.org
   systemctl --user status werkbank-runner
   ```

The installer prompts for a token or reads `WERKBANK_RUNNER_TOKEN` and stores it in `~/.config/werkbank-runner/token`. The user service captures your PATH and Node location at install time. Reinstall after changing either one. Set service variables in `~/.config/werkbank-runner/env`. `journalctl --user -u werkbank-runner` shows service messages. Check Agents and System before running a card. To disconnect, disable the service and revoke its token. Native Windows installation and agent runs are unverified. For terminal modes and detailed split-user setup, see the [German guide](../betrieb.md#server-und-agents-trennen).

## Backup and restore

The container stores data under `/data`. Default daily backups keep seven copies of the database, attachments and plugins. Repositories, worktrees and the vault key require separate copies. Without its key, stored secrets are unrecoverable. Save the configured `WERKBANK_MASTER_KEY` separately. If the key was generated in the volume, copy it while the container is running:

```sh
docker compose cp werkbank:/data/master.key ./werkbank-master.key
docker compose exec werkbank node apps/server/src/main.ts backup
docker compose cp werkbank:/data/backups ./werkbank-backups
```

To restore a named backup inside the volume, stop the server. Replace BACKUP_NAME with the actual directory name:

```sh
docker compose stop werkbank
docker compose run --rm werkbank node apps/server/src/main.ts restore BACKUP_NAME
docker compose start werkbank
```

For a copy outside the volume, mount that backup directory read-only to `/import` and use `restore /import`. The container's UID 1000 needs read access. Retain the matching vault key and old data until you verify sign-in, projects, attachments and connection access. For update and rollback steps see [Upgrading](upgrade.md).

## Settings reference

| Variable | Purpose |
|---|---|
| `WERKBANK_HOST_PORT` | Host port for local Compose, 4317 by default |
| `WERKBANK_PUBLIC_URL` | Address used by browser sessions, integrations and notifications |
| `WERKBANK_MASTER_KEY` | Vault key override. The default generated file is `/data/master.key` |
| `WERKBANK_OWNER_EMAIL`, `WERKBANK_OWNER_PASSWORD` | Create the owner at first startup instead of using the setup link |
| `WERKBANK_LOG_LEVEL` | Logging verbosity. Default is `info` |
| `WERKBANK_BACKUP` | Set to `0` to disable daily backup |
| `WERKBANK_EMBEDDED_RUNNER` | Default `0`. Use `1` only on isolated development systems |
| `WERKBANK_PROJECTS_ROOT` | Runner directory searched by local-folder imports |
| `WERKBANK_WORKTREE_DAYS` | Runner worktree retention in days. Default is 14 and `0` disables removal |

The image sets `WERKBANK_PORT`, `WERKBANK_HOST` and `WERKBANK_DATA` internally. Keep configuration and any credentials out of Git.

To rotate the vault key, stop the server, run `docker compose run --rm werkbank node apps/server/src/main.ts secrets rotate`, and start the server again. If the key comes from the environment, pass the new key via `WERKBANK_MASTER_KEY_NEW` to the rotation process and update `WERKBANK_MASTER_KEY` before restarting. Retain the former key for archives encrypted with it.
