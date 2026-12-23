# Rename and transition (Werkbank to Runlane)

[Deutsch](../umbenennung.md) · [Upgrading](upgrade.md#rename-werkbank-to-runlane)

The project used to be called "Werkbank". Wherever a name only appeared in code or in the interface it is now Runlane.
Wherever an old name sits in **existing data, cookies, tokens, manifests, environment variables or files**, the rule is:
**the new name is created and documented, the old one is still accepted**. Only a Compose installation needs manual
work before the update ([below](#existing-compose-installation)); the steps are in
[Upgrading](upgrade.md#rename-werkbank-to-runlane).

The alias period is **at least two minor versions** (DECISIONS E-01, E-32). An old name is removed in 0.3.0 at the
earliest and announced in the changelog first.

## What changes

| Area | New (created) | Old (still accepted) |
|---|---|---|
| Environment variables | `RUNLANE_<NAME>` | `WERKBANK_<NAME>` (one startup warning per name; the new name wins) |
| Workspace packages (development only) | `@runlane/*`, root package `runlane` | none |
| Session cookie without HTTPS | `runlane_session` | `werkbank_session` (read; sign-out deletes every name) |
| Session cookie with HTTPS | `__Host-runlane_session` | `runlane_session`, `werkbank_session` (read) |
| API token | `rl_...` | `wb_...` (only the hash is stored; the prefix is not evaluated when checking) |
| Worker token | `rlw_...` | `wbw_...` |
| Run token | `rlr_<run>....` | `wbr_<run>....` |
| Redaction in logs and events | both prefixes | both prefixes |
| Agent environment | `RUNLANE_*` and `WERKBANK_*` are never passed on | none |
| Git credentials of a run (server to runner) | `RUNLANE_GIT_TOKEN`, `RUNLANE_GIT_BASE_URL` | `WERKBANK_GIT_TOKEN`, `WERKBANK_GIT_BASE_URL` (the server sends both, the runner reads the new one first) |
| Restrictions of a run (server to runner) | `runlane_restrict`, `runlane_new_project` | `werkbank_restrict`, `werkbank_new_project` (both sent and read) |
| Read-only card (import) | field `runlane_read_only` | `werkbank_read_only` on cards imported earlier |
| Hook variables for new projects | `RUNLANE_PROJECT_NAME`, `RUNLANE_PROJECT_PATH`, `RUNLANE_REPO_URL` | `WERKBANK_PROJECT_*`, `WERKBANK_REPO_URL` (still set) |
| Plugin manifest (file) | `runlane.plugin.json` | `werkbank.plugin.json` (the plugin host warns; the new file wins) |
| Plugin manifest (field) | `"runlane": ">=1.0 <2"` | `"werkbank": ">=1.0 <2"` |
| Plugin UI | `window.runlane`, message field `runlane` | `window.werkbank` (alias of the same object), message field `werkbank` |
| Database file in the data folder | `runlane.db` (new folder) | `werkbank.db` (an existing file is used unchanged; both in one folder stops the start with a message) |
| Backups | `runlane.db` in the backup folder | backups with `werkbank.db` can be restored |
| Browser settings | `runlane.language`, `runlane.onboarding.mode.*`, `runlane.favorites.*` | `werkbank.*` (read, the new key is written) |
| Runner data folder | `~/.runlane-runner` | `~/.werkbank-runner` as long as it is the only one |
| Runner configuration, service | `~/.config/runlane-runner/`, `runlane-runner.service` | as long as `~/.config/runlane-runner/` is missing, `runner install` copies token, `env`, `server` and the pairing files once and removes the old service |
| Runner on Windows | task `Runlane-Runner`, `%LOCALAPPDATA%\runlane-runner` | `install-runner.ps1` sets up a separate account with the task `RunlaneIsolatedRunner`, pairs again and then removes the tasks `Werkbank-Runner` and `Runlane-Runner` of the signed-in user |
| Runner hook file | `~/.config/runlane/hooks.json` | `~/.config/werkbank/hooks.json` as long as it is the only one |
| Runner program (release file) | `runlane-runner.mjs`, command `runlane` | Solo packages also contain `werkbank-runner.mjs` so that the updater of older installations accepts the package |
| Compose | service and image `runlane`, project `runlane` | the volumes keep their names (`werkbank_data`, `werkbank_caddy_data`, `werkbank_caddy_config`) so nothing is orphaned |
| Cloud execution (GitHub Actions) | `.github/workflows/runlane.yml`, marker `RUNLANE_RESULT`, branches `runlane/...` | `werkbank.yml` in the repository keeps working (branches `werkbank/...`, marker `WERKBANK_RESULT`) |
| Branch prefix of new cards | `runlane/...` | existing cards keep their branch |
| `User-Agent` of outgoing requests | `runlane` | none |
| Diagnostics download name | `runlane-diagnostics.json` | none |

## Existing Compose installation

For an installation with its own `docker-compose.override.yml` (service `werkbank`, `./data:/data`) and `werkbank.db`
in the data folder.

1. Take a backup ([operations](operations.md)), then stop the old version so the port is free and two servers never work
   on the same data: `docker compose -p werkbank down` (without `-v`).
2. Get the new version. In the override file rename the service `werkbank:` to `runlane:`; `./data:/data` stays and
   still replaces the named volume. An `image: werkbank:local` becomes `runlane:local`. Without this change Compose stops
   with `has neither an image nor a build context`.

   A script does steps 2 and 3 (needs Node): `node scripts/migrate-compose-override.mjs` lists the affected lines
   without writing anything (and without printing values); with `--write` it changes the file after keeping a copy
   `docker-compose.override.yml.bak`. The service name, `image: werkbank:local`, references in `depends_on` and the
   `WERKBANK_*` variables of the service are moved, everything else stays unchanged.
3. Under `environment` in the override file rename `WERKBANK_<NAME>` to `RUNLANE_<NAME>`: the shipped file sets
   `RUNLANE_EMBEDDED_RUNNER`, `RUNLANE_BACKUP` and `RUNLANE_PUBLIC_URL` with defaults, and the new name wins. A `.env`
   with old names keeps working.
4. Check `docker compose config`, then `docker compose up -d --build`. `./data/werkbank.db` stays in use unchanged; do
   not rename it and do not put a `runlane.db` next to it.

The container now has a read-only root file system (writable: `/data`, `/tmp`, `/home/node`) and resource limits
(`RUNLANE_SERVER_MEM_LIMIT`, `_CPUS`, `_PIDS_LIMIT`); `./data` must be writable for UID 1000. The embedded runner is
off without `RUNLANE_EMBEDDED_RUNNER=1`.

## Names that stay on purpose

These names are part of the protocol between server, runner and agent, or part of stored checksums. Renaming them would
break running runs, older runners or open approvals. They change at the earliest with a new protocol version
(DECISIONS E-32).

| Name | Why |
|---|---|
| MCP servers `werkbank` and `werkbank-plugins`, tool names `mcp__werkbank__*` | The runner recognises questions and approvals by them; an older runner only knows these names. |
| `werkbank-token:` in plugin configurations | Placeholder the gateway redeems inside the runner. |
| Namespace `werkbank` in the checksum of an approval | Open approvals would become invalid. |

## Remaining occurrences

`grep -rIni werkbank` (without `node_modules`, `pnpm-lock.yaml`, `data/`, `test-results/`, `CHANGELOG.md`, the old
entries of `DECISIONS.md` and internal planning notes) lists only the places below. Each has a reason.

| Place | Reason |
|---|---|
| `packages/runner-core/src/env-alias.ts`, `env.ts`, `apps/server/src/env.ts`, `config.ts`, `main.ts`, `apps/runner/src/index.ts`, `apps/web/vite.config.ts`, `packages/db/src/seed-cli.ts` | Environment alias (E-01): `WERKBANK_<NAME>` is read after `RUNLANE_<NAME>`; `env.ts` blocks both prefixes for agents. |
| `packages/runner-core/src/executors/template.ts`, `template-executor.ts`, `worktrees.ts`, `packages/plugin-sdk/src/manifest.ts` | Allowlists and filters must know both prefixes (`WERKBANK_*` never reaches agents or plugins). |
| `packages/runner-core/src/new-project.ts` | Hook variables `WERKBANK_*` are still set for existing hook scripts; old hook file location; old marker key. |
| `Dockerfile`, `docker-compose.yml`, `docker-compose.vps.yml`, `deploy/check-image.sh`, `deploy/enterprise/check-hardened.sh`, `deploy/enterprise/worker.sh`, `deploy/alpha/upgrade.sh`, `.env.example` | `${RUNLANE_X:-${WERKBANK_X}}` substitutions and the health check read the old variables as well; volume names `werkbank_*` are kept so existing data is found. |
| `apps/server/src/auth/session.ts` | Cookie `werkbank_session` is read and deleted, never written. |
| `apps/server/src/mcp/access.ts`, `packages/shared/src/redact.ts` (patterns), `apps/server/src/runners/worker-token.ts` (comments only) | Token prefixes `wbr_`, `wbw_`, `wb_` stay valid and are redacted. |
| `packages/plugin-sdk/src/manifest.ts`, `ui-bridge.ts`, `packages/shared/src/plugin-manifest.ts`, `apps/web/src/components/plugins/bridge.ts`, `docs/PLUGINS.md` | Old manifest file and field, `window.werkbank`, message field `werkbank`. |
| `packages/db/src/database-file.ts`, `apps/server/src/backup/files.ts`, `deploy/alpha/restore.sh` | Database file `werkbank.db` and old backups. |
| `apps/runner/src/cli.ts`, `install.ts`, `deploy/windows/install-runner.ps1` | Old runner folders, service and task are taken over and removed. |
| `packages/runner-core/src/mcp.ts`, `capabilities.ts`, `apps/server/src/runs/service.ts`, `import/service.ts`, `git/service.ts`, `new-project/service.ts` | Old wire and card keys (`werkbank_restrict`, `werkbank_read_only`, `WERKBANK_GIT_*`) are still sent or read. |
| `apps/server/src/cloud/actions-api.ts`, `runner.ts`, `packages/runner-core/src/executors/fake.ts` | Old workflow file `werkbank.yml`, branch prefix `werkbank/`, marker `WERKBANK_RESULT`, fence `werkbank-fake`. |
| `packages/mcp-gateway/src/approvals.ts`, `packages/runner-core/src/mcp.ts` | Marker `WERKBANK_APPROVAL_PENDING` is still recognised. |
| `apps/server/src/mcp/server.ts`, `runs/service.ts`, `approvals/service.ts`, `new-project/service.ts`, `packages/mcp-gateway/src/config.ts`, `gateway.ts`, `token.ts`, `packages/prompts/src/index.ts`, `packages/runner-core/src/executors/claude-code-terminal.ts`, `fake.ts`, `mcp.ts` | Protocol names that stay (MCP server names, `mcp__werkbank__*`, `werkbank-token:`, checksum namespace). |
| `apps/web/src/i18n/locale.ts`, `apps/web/src/lib/legacy-storage.ts`, `routes/welcome.tsx`, `components/home/Finder.tsx`, `components/card/History.tsx` | Old browser storage keys and the old payload key of issue conflicts. |
| `apps/server/src/auth/common-passwords.ts` | Blocklist entries (`werkbank123` and similar) stay forbidden. |
| `scripts/migrate-compose-override.mjs` and its test | Recognise the old service, image and variable names in order to replace them. |
| `LICENSE` | Legal text; the copyright holder line is the owners' decision. |
| `docs/umbenennung.md`, this file, `docs/upgrade.md`, `docs/en/upgrade.md`, `docs/betrieb.md`, `docs/en/operations.md`, `docs/enterprise.md`, `docs/en/enterprise.md`, `docs/PLUGINS.md`, `CONTRIBUTING.md`, `docs/en/contributing.md`, `scripts/release-check.mjs` | They describe the old names and the transition. |
| Tests (`apps/server/src/rename.test.ts`, `env.test.ts`, `secret-files.test.ts`, `server.test.ts`, `oidc.test.ts`, `scheduler.test.ts`, `browser-hardening.test.ts`, `cloud/cloud.test.ts`, `git/*.test.ts`, `key-scope.test.ts`, `runners/runners.test.ts`, `token-policy.test.ts`, `worker-token.test.ts`, `route-matrix.test.ts`, `plugins/*.test.ts`, `mcp.test.ts`, `actions.test.ts`, `mcp.real.test.ts`, `packages/runner-core/src/**/*.test.ts`, `packages/shared/src/redact.test.ts`, `apps/runner/src/*.test.ts`, `apps/web/src/**/*.test.ts`, `e2e/runs.spec.ts`) | They cover the old names on purpose (compatibility tests) or use the protocol names that stay. |

## Check

`apps/server/src/rename.test.ts` checks: old cookie, token prefixes, environment variables, plugin manifest, database file
and old backups are accepted; new names are created; the redactor removes both generations of tokens; agents never see
either generation of settings. `deploy/enterprise/check-upgrade.sh` rehearses the upgrade of a seeded volume from the
previous release image.
