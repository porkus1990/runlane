# Operations: local, server and Docker

## Local Docker

From the checkout, run:

```bash
docker compose up -d --build
docker compose logs werkbank
```

Open the setup link in the server log and create the owner account. The default local address is `http://localhost:4317`. For a custom host port use `WERKBANK_HOST_PORT=8099 docker compose up -d`. The app image does not include agent CLIs. Connect a [runner](/help/runner) with a signed-in [Claude](/help/claude) or [Codex](/help/codex).

## Local without Docker

Install Node 22.18 or later and the pnpm version listed in the repository. Run `pnpm install`, `pnpm build` and `pnpm start`. The embedded runner uses executables available to the server user. Keep server secrets separate from any user running repository commands. See [Security](/help/sicherheit).

## Remote and mobile access

For the VPS Compose configuration, point your DNS at the server, make ports 80 and 443 available to Caddy, and set `WERKBANK_DOMAIN` in the Compose environment. Use `docker compose -f docker-compose.vps.yml up -d --build` and fetch the initial setup link with `docker compose -f docker-compose.vps.yml logs werkbank`.

For private access over Tailscale, `tailscale serve --bg 4317` uses the default local port. Set `WERKBANK_PUBLIC_URL` to the displayed HTTPS address and restart the service. When the public URL is HTTPS, sign in through it so secure cookies work.

## Backups and updates

Daily backups contain the database, attachments and plugins. Keep an off-volume copy and protect the vault key separately. Backups exclude repositories and worktrees. Before updating, follow the restore and rollback instructions in the repository guide `docs/en/operations.md`. [System](/system) shows backup and runner status. `docker compose down -v` deletes the volume.
