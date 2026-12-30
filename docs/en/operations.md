# Operations

[Deutsch](../betrieb.md) · [Troubleshooting](troubleshooting.md) · [Upgrading](upgrade.md)

## Fresh Docker installation

Start in a checkout of this repository with Docker and Compose 2.20 or later:

```sh
docker compose up -d --build
docker compose logs runlane
```

BuildKit uses a temporary memory-backed filesystem for the development dependencies and intermediate build products. Allow enough RAM for this step. After fetching packages, compilation and installation run offline. The runtime image includes production dependencies, the built web app and the runner.

Open the setup link from the local log and create the owner account. The default local address is `http://localhost:4317`, bound to loopback. To change the host port, set `RUNLANE_HOST_PORT` (for example 8099) before starting and use that port in your browser. Open Demo from the initial project view to explore with sample data. The image includes the server, UI and embedded runner, without LLM agent CLIs. Keep passwords, setup links and tokens private.

Open the setup link and create the owner account. It is printed once to standard output (`docker compose logs`) and written to `<data>/setup-link.txt` (mode 0600, `/data/setup-link.txt` in the container), which is deleted after setup. The structured log only says "setup pending" and never contains the token; a restart before setup issues a new link. The default local address is `http://localhost:4317`, bound to loopback. To change the host port, set `RUNLANE_HOST_PORT` (for example 8099) before starting and use that port in your browser. Open Demo from the initial project view to explore with sample data. The image includes the server, UI and embedded runner, without LLM agent CLIs. Keep passwords, setup links and tokens private.

For TLS on a VPS, configure DNS, open ports 80 and 443 for Caddy and set `RUNLANE_DOMAIN` in the Compose environment. Use `docker compose -f docker-compose.vps.yml` in all commands. For private Tailscale access, point `tailscale serve --bg 4317` at the local port and use the resulting HTTPS URL for `RUNLANE_PUBLIC_URL`. When this URL is HTTPS, use it for sign-in so secure cookies work.

## Local CLI setup

Use Node 22.18 or later and the pnpm version listed in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

The embedded runner sees the server user's Git installation and agent CLIs. Install and sign in under the operating-system user that starts the runner. Use `claude auth login` and `claude auth status` for Claude Code or `codex login` and `codex login status` for Codex. Provider sign-in, a reachable runner and access to a model are separate. Hosted repository runs require a Git connection with the appropriate provider permissions. For your first Code card, link a test repository, add a small task with a clear acceptance criterion and move it into the run-triggering column. Review the branch or pull request and checks before merging.

## Separate runner

The embedded runner is disabled by default. Keep `RUNLANE_EMBEDDED_RUNNER=0`. Prefer a separate unprivileged user without sudo, Docker access or access to server files, or a separate machine. The runner connects to the server.

1. In Settings → Runners, generate a unique token.
2. Run `pnpm --filter @runlane/runner build` in the checkout. Copy `apps/runner/dist/runlane-runner.mjs` to the runner machine.
3. From that machine as the runner user, install the service on Linux or on WSL with systemd enabled:

   ```sh
   node runlane-runner.mjs runner install --server https://runlane.example.org
   systemctl --user status runlane-runner
   ```

The installer prompts for a token or reads `RUNLANE_RUNNER_TOKEN` and stores it in `~/.config/runlane-runner/token`. The user service captures your PATH and Node location at install time. Reinstall after changing either one. Set service variables in `~/.config/runlane-runner/env`. `journalctl --user -u runlane-runner` shows service messages. Check Agents and System before running a card. To disconnect, disable the service and revoke its token. Native Windows installation and agent runs are unverified. For terminal modes and detailed split-user setup, see the [German guide](../betrieb.md#server-und-agents-trennen).

## Backup and restore

The container stores data under `/data`. Default daily backups keep seven copies of the database, attachments and plugins. Repositories, worktrees and the vault key require separate copies. Without its key, stored secrets are unrecoverable. Save the configured `RUNLANE_MASTER_KEY` separately. If the key was generated in the volume, copy it while the container is running:

```sh
docker compose cp runlane:/data/master.key ./runlane-master.key
docker compose exec runlane node apps/server/src/main.ts backup
docker compose cp runlane:/data/backups ./runlane-backups
```

To restore a named backup inside the volume, stop the server. Replace BACKUP_NAME with the actual directory name:

```sh
docker compose stop runlane
docker compose run --rm runlane node apps/server/src/main.ts restore BACKUP_NAME
docker compose start runlane
```

For a copy outside the volume, mount that backup directory read-only to `/import` and use `restore /import`. The container's UID 1000 needs read access. Retain the matching vault key and old data until you verify sign-in, projects, attachments and connection access. For update and rollback steps see [Upgrading](upgrade.md).

### Schema version and downgrade protection

Every backup records `schema_version` (timestamp of the newest applied migration) in `manifest.json`. `restore` refuses a backup whose schema is newer than the running code and changes nothing. `restore --force-newer <name>` overrides this for deliberate exceptions only; an older server still will not start on that data. The server also refuses to start (exit code 1) on a database written by a newer version. See [Rollback](upgrade.md#rollback-after-an-update). Older backups without `schema_version` are accepted; the database check during restore still applies.

### Automatic backup to an external target

`RUNLANE_BACKUP_POST_COMMAND` copies each new automatic backup off the volume (rsync, rclone, object storage). It runs without a shell and with a time limit (`RUNLANE_BACKUP_POST_TIMEOUT_SECONDS`). Output and path never appear in logs, only the program name and the result (`failed`, `timeout`).

A failed backup or hook shows up as metrics `runlane_backup_failed` and `runlane_backup_hook_failed` (1 = failed, rule `RunlaneBackupFailed` in `deploy/enterprise/alerts.yml`), a "backup failed" notice in diagnostics, audit entries `backup.failed` / `backup.hook_failed`, and a notification over the configured channels (when "run failed" notifications are on; once per incident, not hourly). The flag clears after the next success and is kept in memory, so a restart resets it.

Encryption: the server does not encrypt backups itself (a backup is a folder with a database; no new dependency for an archive format). Encrypt and sign in the command or with `deploy/enterprise/backup.sh` ([enterprise notes](enterprise.md)). Until then the automatic backup sits unencrypted (modes 0700/0600) in the volume. This is a known gap.

## Logs

The server writes one JSON line per event to stdout (`docker compose logs runlane`). Every line has `level`, `time` and `msg`; lines belonging to a request also carry `reqId`. Errors appear as an `err` object (type, message, stack trace) in the log only, never in the response to the browser.

- Request ID: every response carries the header `x-request-id`; error responses repeat it as `request_id` next to `error`. Ask people reporting a problem for the ID and find all related lines with `docker compose logs runlane | grep <ID>`. An `x-request-id` set by a proxy is kept if it matches `^[A-Za-z0-9._-]{8,64}$`; otherwise the server generates a new one.
- Redaction: known key patterns, `Authorization` and `Cookie` headers, fields such as `password`/`token`/`secret` and all registered secrets are replaced (`[redacted]`) before writing. This also covers agent output and runner events that are stored in the database.
- Size: the Compose files set `json-file` with `max-size: 10m` and `max-file: 5` for every service (at most 50 MB per service). With another log driver or plain `docker run`, set limits yourself.
- The `secrets`, `backup` and `restore` commands print readable text to stdout/stderr instead of JSON.

## After a runner crash

If a runner dies hard (SIGKILL, power loss, out of memory), the agent keeps running in its own process group. For each run the runner therefore writes `<data dir>/runs/<run id>/agent.pid` (JSON with the process group and its start time, mode 0600) and deletes it on a normal end. On the next start, before claiming any run, the runner checks all such files. If the group is still alive and the start time matches, it ends the group (SIGTERM, SIGKILL after 3 seconds) and logs it. If the start time differs, only the file is removed, so a reused PID never hits a foreign process.

The start time is only available on Linux (`/proc`). On macOS and Windows the runner removes the file and warns if the group still seems alive, but kills nothing; end such leftovers by hand. Terminal-mode runs (herdr, tmux, web terminal) write no file.

Each worktree also has a lock file `<data dir>/locks/<name>.lock` (run, process, start time). A second run in the same worktree, even from a second runner process on the same data dir, fails with a clear message. The lock of a dead process is taken over automatically.

### Runner outbox

Everything a run reports is also written to `<data dir>/runs/<run id>/outbox.jsonl` (mode 0600, one JSON line per message with its `seq`, append-only; server acknowledgements are lines of their own). Writes and `fsync` happen in groups, the result and the workspace immediately. After a runner restart it sends again, when connecting, everything the server has not acknowledged; the server stores each `seq` once. A run whose agent died with the runner is reported as failed (`runner_restarted`); its agent is not resumed. The file is deleted as soon as the server has acknowledged the end of the run. Files still unacknowledged after 7 days are dropped with a log warning.

Each run has a cap (`RUNLANE_RUNNER_EVENT_CAP`, `RUNLANE_RUNNER_OUTBOX_MAX_MB`). Beyond it the runner summarises plain output only and reports at the end how many lines that was. If the file cannot be written (disk full, missing rights) the runner ends the run with `exit_reason=outbox_failed` instead of carrying on unprotected; reports and the result still go over the connection. After a hard crash the output of the last fraction of a second may be missing.

## Settings reference

| Variable | Purpose |
|---|---|
| `RUNLANE_HOST_PORT` | Host port for local Compose, 4317 by default |
| `RUNLANE_PUBLIC_URL` | Address used by browser sessions, integrations and notifications. With `https://` the session cookie is `__Host-runlane_session` and the server sends HSTS. Only requests from this origin may write |
| `RUNLANE_ALLOWED_ORIGINS` | Further browser origins that may write, comma separated, `http(s)://host[:port]` without path (for example a second domain). Default empty |
| `RUNLANE_MASTER_KEY` | Vault key override. The default generated file is `/data/master.key`; also `RUNLANE_MASTER_KEY_FILE`, and `RUNLANE_REQUIRE_EXTERNAL_KEY=1` forbids the file |
| `RUNLANE_OWNER_EMAIL`, `RUNLANE_OWNER_PASSWORD` | Create the owner at first startup instead of using the setup link |
| `RUNLANE_SESSION_IDLE_MINUTES` | Session idle timeout in minutes (default 480, allowed 5 to 10080, `0` = off); activity extends it, and the session still ends after `RUNLANE_SESSION_HOURS` |
| `RUNLANE_LOG_LEVEL` | Log level: `fatal`, `error`, `warn`, `info` (default), `debug`, `trace`, `silent`. Other values stop the start. The old name `WERKBANK_LOG_LEVEL` remains an alias |
| `RUNLANE_BACKUP` | Set to `0` to disable daily backup |
| `RUNLANE_BACKUP_POST_COMMAND` | Command run after every successful automatic backup; the backup folder is appended as the last argument. Split at spaces and started without a shell: no quotes, variables or pipes (use a script for that). Default: empty |
| `RUNLANE_BACKUP_POST_TIMEOUT_SECONDS` | Time limit for the command, then it is killed (default 60, 1 to 3600) |
| `RUNLANE_EMBEDDED_RUNNER` | Default `0`. Use `1` only on isolated development systems |
| `RUNLANE_PROJECTS_ROOT` | Runner directory searched by local-folder imports |
| `RUNLANE_WORKTREE_DAYS` | Runner worktree retention in days. Default is 14 and `0` disables removal |
| `RUNLANE_RUNNER_MAX_GB` | Runner only. Upper bound for the runner's whole data folder in GB (default 0 = none). When exceeded, the runner removes the oldest finished worktrees and then unused mirrors before a run; if that is not enough the run ends with `runner_disk_low`. See [Runner disk space](#runner-disk-space) |
| `RUNLANE_RUNNER_MIN_FREE_MB` | Runner only. At least this many MB must be free on the data folder's volume; otherwise the runner cleans up first and then refuses the run with `runner_disk_low` (default 1024, `0` = no check) |
| `RUNLANE_MIRROR_DAYS` | Runner only. A mirror without worktrees and without commits that exist only there is removed after this many days without use (default 60, `0` = never) |
| `RUNLANE_AGENT_MEMORY_MAX_MB` | Runner only, optional. Memory limit per agent process (`systemd-run --user --scope -p MemoryMax=...`), Linux with a usable systemd only; otherwise a warning in the run. Default: off |
| `RUNLANE_AGENT_CPU_NICE` | Runner only, optional. Nice value 1 to 19 for agent processes (`nice -n`); `0` or empty = unchanged. Default: off |
| `RUNLANE_AGENT_NOFILE` | Runner only, optional. Open-file limit per agent process (`ulimit -n`). Default: off |
| `RUNLANE_CANCEL_TIMEOUT_SECONDS` | Runner only. After a cancel the runner keeps sending SIGKILL to the agent's process group until it is gone; after this many seconds it reports `cancel_failed` (default 60) |
| `RUNLANE_RUNNER_SELF_FENCE_SECONDS` | Runner only. After this many seconds without a server connection the runner ends its agents itself and keeps the work locally (default: the grace the server announces, `RUNLANE_RUNNER_GRACE_MIN`, plus 30 s; 120 with older servers, minimum 10, invalid values mean the default) |
| `RUNLANE_RUNNER_EVENT_CAP` | Runner only. Most events a run keeps in its outbox (default 20000). Beyond that only plain output (log, message, tool call and result) is summarised ("N events omitted"); status, cost, result and the end are never dropped. |
| `RUNLANE_RUNNER_OUTBOX_MAX_MB` | Runner only. Size of a run's reports in the outbox in MiB (default 16), same effect as the event cap. |
| `RUNLANE_PARKED_DAYS` | Days a run may wait for an answer or approval before it ends (default 14, range 1 to 365, `0` = never), see [Waiting runs](#waiting-runs) |
| `RUNLANE_RETRY_MAX_ATTEMPTS` | Automatic retries of a run after a transient failure (default 3, range 0 to 10, `0` = off), see [Queue and retries](#queue-and-retries) |
| `RUNLANE_RETRY_BASE_SECONDS` | Base of the wait between retries in seconds (default 30, range 1 to 900; the wait never exceeds 15 minutes) |
| `RUNLANE_RUNNER_GRACE_MIN` | Minutes an unreachable runner keeps its runs (default 30, range 2 to 720). After 90 s the run only shows "connection lost" and the card stays locked; it is given up after the grace period. A success the same runner reports later still counts while nothing followed the run |
| `RUNLANE_READY_MIN_FREE_MB`, `RUNLANE_READY_MIN_FREE_PERCENT` | `/ready` reports unavailable below this free space in the data directory. Defaults 500 and 5; both must hold, `0` disables a limit |
| `RUNLANE_WORKER_TOKEN_TTL_MINUTES` | Lifetime of one-time worker tokens in minutes (default 30, 5 to 240; for a run-bound token at most the run's `max_runtime_min` + 5) |
| `RUNLANE_TOKEN_MAX_DAYS` | Longest lifetime of new API tokens in days (default 365, 1 to 3650). New tokens default to 90 days, or this value if smaller |
| `RUNLANE_TOKEN_RATE_PER_MINUTE` | Requests per API token and minute (default 600, `0` disables). Above it: 429 with `Retry-After`; counted per server process |

### Secrets from files

Every secret variable also exists as `<NAME>_FILE` (Docker/Kubernetes secrets convention): the value is the path of a file whose content is read as the secret. This applies to `RUNLANE_MASTER_KEY`, `RUNLANE_MASTER_KEY_NEW`, `RUNLANE_OIDC_CLIENT_SECRET`, `RUNLANE_METRICS_TOKEN`, `RUNLANE_OWNER_PASSWORD`, `RUNLANE_SETUP_TOKEN` and `RUNLANE_RUNNER_TOKEN` (runner); `RUNLANE_<NAME>_FILE` remains an alias.

- The file must be a regular file (not a directory), at most 64 KiB and not empty. It is read as UTF-8 and one trailing line break is removed.
- Setting `NAME` and `NAME_FILE` together stops the start, as does a missing or unreadable file. Messages never contain the content.
- A file readable by group or others produces a startup warning (no abort). Use mode `0400` or `0600`; in Compose set `mode: 0400` on the secret.
- `docker-compose.secrets.example.yml` shows a setup with Docker secrets.

The vault key has three modes: from `RUNLANE_MASTER_KEY`, from `RUNLANE_MASTER_KEY_FILE`, or, when both are missing or empty, from `master.key` next to the database (the server warns that the key sits beside the data). With `RUNLANE_REQUIRE_EXTERNAL_KEY=1` (default `0`) the server refuses to start without an external key.

The owner password from `RUNLANE_OWNER_PASSWORD` or `_FILE` is only needed at first start. If it is still set afterwards the server warns on every start; remove it.

## Worker operating profile

Environment variables of [`deploy/enterprise/worker.sh`](../../deploy/enterprise/worker.sh) and [`worker-reap.sh`](../../deploy/enterprise/worker-reap.sh) (single-use workers, see [Enterprise](enterprise.md)). They belong to the scripts, not to the server.

| Variable | Meaning |
|---|---|
| `RUNLANE_NETWORK` | Required. Dedicated Docker network (never `host`/`bridge`); for an HTTPS server `--internal` or a proxy |
| `RUNLANE_SERVER` | Required. Server URL (`https://`; `http://` only inside an internal network) |
| `RUNLANE_WORKER_IMAGE` | Required. Approved worker image |
| `RUNLANE_WORKER_TOKEN_FILE` | Required. File with the one-time token, mode 0600/0400 |
| `RUNLANE_WORKER_PROXY` | Allowlist proxy (`http://host:3128`, no credentials); passed to the worker as `HTTPS_PROXY`/`HTTP_PROXY` |
| `RUNLANE_WORKER_ALLOW_OPEN_EGRESS` | `1` allows HTTPS without an `--internal` network and without a proxy (egress is restricted elsewhere); warns on every start. Default `0`: abort |
| `RUNLANE_WORKER_AGENT_AUTH_FILE` | File with agent credentials (0600/0400), mounted read-only at `/run/secrets/runlane_agent_auth` |
| `RUNLANE_WORKER_RUN_ID` | Run ID for container name and label (`[A-Za-z0-9_.-]`, at most 64 characters); random name if unset |
| `RUNLANE_WORKER_MAX_MINUTES` | Wall-clock limit of the worker (default 65 = `max_runtime_min` 60 + 5) |
| `RUNLANE_WORKER_TMPFS_MB` | Size of `/work` (default 1024) |
| `RUNLANE_WORKER_MEMORY_MB` | Memory limit (default tmpfs + 256 + 1024); tmpfs counts against it, values below tmpfs + 256 + 256 are refused |
| `RUNLANE_WORKER_CPUS` | CPU limit (default 2) |
| `RUNLANE_WORKER_NOFILE` | `nofile` limit (default 4096) |
| `RUNLANE_WORKER_STOP_TIMEOUT` | `--stop-timeout` in seconds (default 30) |
| `RUNLANE_WORKER_MAX_SECONDS` | Replaces the minute limit (tests only) |
| `RUNLANE_WORKER_REAP_GRACE_MINUTES` | `worker-reap.sh`: margin on top of the limit (default 5) |
| `RUNLANE_WORKER_REAP_MAX_AGE_SECONDS` | `worker-reap.sh`: replaces limit and margin (tests only) |

### Runner disk space

The runner cleans up at start and every six hours: worktrees without a run are removed after `RUNLANE_WORKTREE_DAYS` (open changes stay as a commit on the branch), mirrors under `<data>/repos` without worktrees and without a branch that exists only there after `RUNLANE_MIRROR_DAYS` without use. The other mirrors get `git pack-refs --all` and `git gc --auto`. There is no protocol message that tells the runner about "merged" or "archived"; the age rule is enough.

Before every run the runner checks the space. If `RUNLANE_RUNNER_MAX_GB` is set and the data folder is larger, or less than `RUNLANE_RUNNER_MIN_FREE_MB` is free, it first removes the oldest finished worktrees, then unused mirrors, never anything a run uses. If that is not enough the run ends immediately with `exit_reason=runner_disk_low` and a message in the run naming the limit and the actual value. With a quota set the data folder is measured again before each run; with very many files that takes a few seconds.

### Resources for agents

On a normal runner (no container) agent processes can be limited. Without `RUNLANE_AGENT_MEMORY_MAX_MB`, `RUNLANE_AGENT_CPU_NICE` and `RUNLANE_AGENT_NOFILE` nothing changes. On Linux the runner starts the agent through `sh -c 'ulimit -n ...; exec nice -n ... "$@"'` and, for the memory limit, through `systemd-run --user --scope -p MemoryMax=...M`. The memory limit needs a running user instance of systemd; if `systemd-run` is missing or not permitted, the run shows a warning ("is not applied"), the agent still starts, and nice and the file limit still apply. On macOS nice and the file limit apply, on Windows none of the three. Invalid values are ignored and reported. For containers use the Compose limits instead (see [Container hardening](#container-hardening)).

### Cancel is confirmed

After "Cancel" the runner ends the agent and reports "cancelled" only once its process group is provably gone. If it still exists after the grace period the run shows the warning `cancel_pending` and the runner sends SIGKILL to the group with growing pauses. If it does not disappear within `RUNLANE_CANCEL_TIMEOUT_SECONDS` the run ends as failed with `exit_reason=cancel_failed`: the worktree stays locked (no second run, no clean-up), the runner logs the process group, and `agent.pid` stays so that the next start checks it again. Then end the process by hand (often a process in state D waiting for disk or network, or a child with `setsid` in its own group that the group check cannot see).

## Queue and retries

**Order.** Waiting runs are assigned by card priority (`hoch`, `mittel`, `niedrig`), then round-robin across projects, and within a project the oldest first. A project with many cards does not push others back: a project's queue advances by the runs it already has working. `max_parallel_runs` per project and the global limit still apply. Each assignment reads only a bounded candidate list from the database (at most 50 runs per project and priority, 200 in total); the assignment itself is one atomic update, so a run is never handed out twice.

**Retries.** A run that fails for a transient reason (`runner_lost`, network error, provider throttling) is queued again automatically up to `RUNLANE_RETRY_MAX_ATTEMPTS` times (default 3). The wait grows exponentially (`RUNLANE_RETRY_BASE_SECONDS` times 2 to the power of attempt minus 1, with about ±25 % jitter, at most 15 minutes); the earliest start is stored in the database and survives a restart. The card and the run show "Next attempt from ...". Final failures are not retried: errors of the task itself, exceeded limits (`budget_exceeded`, `tokens_exceeded`, `turns_exceeded`), `timed_out`, `parked_expired` and cancellations by people. The daily limit per card applies to retries too: once it is reached the run stays failed and the card is reported. With `RUNLANE_RETRY_MAX_ATTEMPTS=0` there are no automatic retries (before, a lost run was retried once immediately).

**Retries by phase.** A run that fails before the setup command or the agent started (for example while fetching) provably changed nothing: it is repeated up to three times with a growing wait and does not count against the card's daily limit. Missing required tools, a missing login or an unsuitable runner are configuration errors (`missing_tools`, `agent_login_missing`, `runner_configuration`): no retry, no unresolved external action. When the agent reports a usage limit (`usage_limit`), the next run starts after the reset on its own if the agent had no shell; otherwise check first whether anything was published. Older runners report no phase; then the manual check applies as before.

**Automatic rework.** If the test command fails after the agent run, or (only with `defaults.ci_repair`, off by default) the pull request's CI is red, a rework starts with the test output or the names of the failed checks (as foreign text). At most `defaults.repair_rounds` in a row (default 2, `0` = off), once per head commit for CI, only within the card, project and daily budget, and cancellable like any run. Afterwards the card goes to review with a comment and a `checks_failed` event. Automatic rework and rework asked for by a person do not count against "runs per card and day".

**Syncing the target branch.** Before every rework the runner merges the current target branch into the card branch (no rebase, no force). On conflicts the agent gets the list of files. If they stay unresolved, the run ends with `merge_conflict`, nothing is published, and the state is kept in the runner's mirror on `runlane-rescue/…`.

**Automatic review.** The review card gets the published head commit of the run with read tools only (no shell, no writing, no publishing), plus base, head, diffstat, diff (large: file `.runlane-review.diff`) and test output. Findings (blocker, major, minor) appear as a comment and a `review_result` event in the reviewed card. With `defaults.review_rework: true` (off by default) a blocker or major finding starts exactly one rework. Without a published commit, or with an executor other than `claude-code`, only the report is reviewed.

**Acceptance criteria.** Every list item (otherwise every line) of the acceptance criteria is one criterion. The agent reports status and evidence for each; unmet or unanswered ones appear as a comment and in the `criteria_result` event. The card text is never changed. `POST /api/cards/:id/criteria/suggest` starts a read-only research run whose proposal (`criteria_suggested`) a person takes over.

**Plan tasks and cost limit.** Without the strict budget the upper estimate per attempt is a soft limit for a dispatched plan task: the run stops when the reported cost passes it; the provider does not guarantee this. Project and daily budgets still apply. The strict profile stays closed while it cannot be enforced. If a run only reports tokens (visible terminals), the cost is estimated from the price table (cached tokens at the input rate) and marked as estimated; without a price for executor and model it stays unknown.

**Cleanup.** When a card is done (column "done", merged or archived) the runner removes its worktrees within about a minute; open changes are saved to the card branch first. Each mirror is maintained with `git gc` at most once a week.

## Waiting runs

A run that waits for an answer (`needs_input`) or an approval (`awaiting_approval`) uses no runner but keeps its card busy. After `RUNLANE_PARKED_DAYS` days (default 14, `0` = never) the server ends it as `cancelled` with reason `parked_expired`: an open approval is closed as `expired`, the card gets a note, the audit entry `run.parked_expired` is written and the "run failed" notification is sent. The card is free afterwards and can be started again. One day before, a single note appears on the card and a notification ("Waiting run expires soon") is sent. The period starts when the run began to wait; it lives in the database and survives a restart. The check runs on the server's existing 10-second tick.

## Container hardening

Both Compose files start the server with a read-only root filesystem (`read_only`), `no-new-privileges`, `cap_drop: ALL` and resource limits. Only the data volume `/data` and two `tmpfs` mounts are writable: `/tmp` and `/home/node` (pnpm/plugin download caches, lost on restart). Writes to `/app` or `/etc` fail on purpose. Caddy (VPS) is hardened the same way, with `cap_add: NET_BIND_SERVICE` for ports 80/443; certificates and configuration live in the volumes `caddy_data` and `caddy_config`.

| Variable | Default | Effect |
|---|---|---|
| `RUNLANE_SERVER_MEM_LIMIT` | `2g` | Server memory limit |
| `RUNLANE_SERVER_CPUS` | `2.0` | Server CPU limit |
| `RUNLANE_SERVER_PIDS_LIMIT` | `512` | Maximum processes (agent runs of the embedded runner need headroom) |
| `RUNLANE_SERVER_TMP_SIZE` / `RUNLANE_SERVER_HOME_SIZE` | `512m` / `256m` | Size of the `tmpfs` mounts |
| `RUNLANE_CADDY_MEM_LIMIT` / `RUNLANE_CADDY_CPUS` / `RUNLANE_CADDY_PIDS_LIMIT` | `512m` / `1.0` / `256` | Caddy limits |

The base image and the Caddy image are pinned by digest (Dependabot updates both weekly); the pnpm version in the image is verified against a fixed checksum. After an out-of-memory kill, raise `RUNLANE_SERVER_MEM_LIMIT`.

## Retention

The server deletes nothing on its own except expired sessions. Periods are opt-in (in days, `0` or empty = off); diagnostics report `retention_missing` while no period is set and the database exceeds 1 GiB or `run_events` has more than one million rows.

| Variable | Effect |
|---|---|
| `RUNLANE_RETENTION_RUN_EVENTS_DAYS` | Deletes run events of finished runs older than this. Events of running runs stay. |
| `RUNLANE_RETENTION_CARD_EVENTS_DAYS` | Deletes card history entries older than this. |
| `RUNLANE_RETENTION_RUNS_DAYS` | Deletes finished runs (succeeded, failed, cancelled, timed out) older than this, with their events. Runs of open cards (not archived and not in a "Done" column) stay. |
| `RUNLANE_AUDIT_RETENTION_DAYS` | Deletes older audit events (existing variable). |
| `RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR` | Each audit batch is written there as JSONL (mode 0600, redacted) before deletion. If that fails, nothing is deleted. In a container use a writable path (data volume). |
| `RUNLANE_RETENTION_ORPHAN_ATTACHMENTS` | `1`: deletes files in `<data>/attachments` without a database row (older than 24 hours) and rows without a file. Without it they are only counted. For what the folder holds see [Attachments](#attachments). |
| `RUNLANE_RETENTION_NOTIFICATIONS_DAYS` | Notification delivery log (default 30, `0` = never delete): sent rows after this period, failed and given-up rows after three times as long (90 days). Rows that are not final stay. Unlike the other tables this period is on by default because the log would grow without limit. |
| `RUNLANE_RETENTION_SYNC_RUNS_DAYS` | Sync log (default 30, `0` = never delete): finished sync runs after this period, resolved conflicts after three times as long (90 days). Open conflicts and running runs stay. Runs hold counters and codes only, no content; 30 days leaves enough history for troubleshooting without unbounded growth under frequent syncs. |
| `RUNLANE_RETENTION_PLUGIN_CALLS_DAYS` | Plugin call logs (`<data>/logs/plugin-calls/<run>.jsonl`, default 30, `0` = never delete by age). They hold tool inputs such as recipients and mail texts, so this period is on by default. Logs of deleted runs and projects are always removed. Expired marks of processed events (Stripe 90 days, webhook drafts 180 days) are removed as well. |
| `RUNLANE_RETENTION_VACUUM` | `1`: run `VACUUM` after large deletions (10,000 rows or more). It locks the database while it runs; off by default. |

A pass runs after start and then every 24 hours inside the server process, deletes in batches of 1000 rows with a short pause and stops after five minutes (the rest follows in the next pass). After large deletions the WAL file is truncated. Each pass that deletes something writes the audit event `retention.pruned` with counts per table. Errors are logged as error objects.

Dry run: `POST /api/retention/preview` (owner only) counts per table what a pass would delete and deletes nothing. Metrics (with `RUNLANE_METRICS_TOKEN`): `runlane_retention_last_run_timestamp_seconds` and `runlane_retention_deleted_total{table="..."}` (fixed table names). Backups and provider data are not affected.

## Notifications: delivery and retries

Every notification (approval needed, question, run finished or failed, expiry warning, operator alert such as "backup failed") is first stored per channel (push, ntfy, e-mail) as a row of the table `notification_deliveries` and then sent. The row holds fixed values only: channel, event kind, state, number of attempts, next attempt, a fixed error code and the IDs of card, run and approval. It holds no message text, address, topic or token; the text is rebuilt from the IDs at every attempt.

- **Transient errors** (server not reachable, HTTP 5xx, HTTP 429, temporary SMTP errors) are retried, by default five times after the first attempt: after 30 seconds, 2 minutes, 10 minutes, 1 hour and 6 hours, each with +-20 % jitter. After the last attempt the state is `dead` (dead letter).
- **Permanent errors** (other HTTP 4xx answers, invalid or refused target address, channel not fully set up or switched off meanwhile, SMTP 5xx, card no longer exists) are not retried: state `failed`.
- **Restart-safe:** the timer inside the server process (every 15 seconds and at start) picks up due rows from the database; a restart loses no retry. A retry of a push to several devices sends to all devices again.
- **Visible:** under Settings > Notifications, "Delivery" (owner only) shows the number of sent and failed messages of the last 24 hours, the newest problems with their error code and "Retry" for `failed` and `dead` rows. Diagnostics report `notifications_failed` (with the count, `notificationsFailed24h`) while such rows exist from the last 24 hours. Moving to `dead` writes the audit event `notification.dead` (channel, event kind, code, attempts, no content); a retry by the owner writes `notification.retried`.
- The **test message** ("Send test message") is sent directly and not logged; its answer shows the reason.
- Routes (owner only, browser session only): `GET /api/notifications/deliveries`, `POST /api/notifications/deliveries/:id/retry`.

| Variable | Default | Effect |
|---|---|---|
| `RUNLANE_NOTIFY_MAX_ATTEMPTS` | `5` | Retries after the first attempt (0 to 10); `0` = no retry, a transient error ends as `dead` at once. Above 5 the last delay repeats. |
| `RUNLANE_ISSUE_SYNC_ENGINE` | `1` | Issue mirroring runs on the sync engine (connector `git-issues`); one-time take-over of the state at first start. `0`: old service (deprecated), see [git-issues](sync/git-issues.md) |
| `RUNLANE_SYNC_MAX_PARALLEL` | `2` | Sync runs (pull, board discovery) that run at the same time (1 to 16); at most one per link and per source, see [Sync engine](sync/engine.md) |
| `RUNLANE_SYNC_PROBE_SECONDS` | `10` | Seconds (5 to 3600) between change checks of the sources; `0` = off (then only schedule, webhooks and runs by hand), see [Immediate sync](sync/engine.md#immediate-sync) |
| `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS` | `5` | Attempts (1 to 20) to send one outgoing sync change before it stays as a dead letter (diagnostic notice `sync_failing`); retried with backoff, see [Sync engine](sync/engine.md) |
| `RUNLANE_NOTIFY_RETRY_BASE_SECONDS` | `30` | First delay in seconds (1 to 3600); the later delays are 4, 20, 120 and 720 times that. |
| `RUNLANE_RETENTION_NOTIFICATIONS_DAYS` | `30` | Retention of the delivery log, see [Retention](#retention). |
| `RUNLANE_RETENTION_SYNC_RUNS_DAYS` | `30` | Retention of the sync log, see [Retention](#retention). |

## Metrics and alerts

`/metrics` (Prometheus text format) exists only with `RUNLANE_METRICS_TOKEN` (at least 32 characters, `Authorization: Bearer ...`) and only on the internal network; the Caddyfile answers 404. Labels are fixed enumerations (`status`, `table`, `method`, `code_class`, `route` as a route pattern such as `/api/cards/:id`, unknown paths as `unmatched`); never project names, texts, e-mail addresses or ids. HTTP series are capped at 600 (further ones count under `route="other"`).

| Metric | Type | Meaning |
|---|---|---|
| `runlane_disk_free_bytes`, `runlane_disk_total_bytes` | gauge | free and total space of the volume holding the data directory |
| `runlane_database_size_bytes` | gauge | database file plus WAL |
| `runlane_queue_oldest_age_seconds` | gauge | age of the oldest due queued run (0 = none; retry delays do not count) |
| `runlane_queue_length{status}` | gauge | runs per open state (`queued`, `claimed`, `preparing`, `running`, `awaiting_approval`, `needs_input`) |
| `runlane_runs_finished_total{status}` | counter | finished runs (`succeeded`, `failed`, `cancelled`, `timed_out`); read from the database, so retention can lower it (Prometheus treats that as a reset) |
| `runlane_sync_runs_total{connector,kind,status}` | counter | sync runs since start (`kind`: `pull`, `push`, `discover`; `status`: `succeeded`, `failed`); `connector` is the connector name, never a board or link |
| `runlane_sync_push_total{connector,result}` | counter | outgoing sync changes since start (`result`: `applied`, `conflict`, `rejected`, `retry`, `dead`) |
| `runlane_sync_push_dead` | gauge | changes left as dead letters after all attempts (`RUNLANE_SYNC_PUSH_MAX_ATTEMPTS`); they raise the notice `sync_failing` |
| `runlane_sync_conflicts_open` | gauge | open sync conflicts |
| `runlane_sync_link_last_success_age_seconds` | gauge | age of the oldest last successful run over all links (only the maximum, no link labels; 0 = no run yet) |
| `runlane_sync_webhooks_total{result}` | counter | webhook calls for the sync since start (`result`: `accepted`, `replay`, `throttled`, `rejected`, `not_found`); no link labels, see [webhooks](sync/webhooks.md) |
| `runlane_http_requests_total{method,route,code_class}` | counter | HTTP requests |
| `runlane_http_request_duration_seconds{...}` | histogram | latency, buckets 5 ms to 10 s |
| `runlane_process_resident_memory_bytes`, `runlane_process_heap_used_bytes`, `runlane_process_cpu_seconds_total` | gauge/counter | process |
| `runlane_event_loop_delay_p99_seconds`, `runlane_event_loop_delay_max_seconds` | gauge | event loop delay since the previous scrape |

Plus the existing metrics (`runlane_queued_runs`, `runlane_runners_online`, backup, retention, budget). Alert rules: `deploy/enterprise/alerts.yml` (disk low/critical, queue older than 15 minutes, failure rate above 30%, 5xx rate above 5%, p95 above 2.5 s, database growing more than 1 GiB a day, event loop above 0.5 s, plus the sync rules, see [Sync with other systems](#sync-with-other-systems)). Thresholds are commented in the file and are starting values.

```yaml
scrape_configs:
  - job_name: runlane
    metrics_path: /metrics
    authorization: { type: Bearer, credentials_file: /etc/prometheus/runlane-token }
    static_configs: [{ targets: ['runlane:4317'] }]
rule_files: [alerts.yml]
```

## Sync with other systems

Overview and setup: [Sync](sync/README.md). This is what operations needs.

**Variables** (all optional; tables above):

| Variable | Default | Effect |
|---|---|---|
| `RUNLANE_SYNC_MAX_PARALLEL` | `2` | simultaneous sync runs (1 to 16) |
| `RUNLANE_SYNC_PROBE_SECONDS` | `10` | Seconds (5 to 3600) between change checks of the sources; `0` = off (then only schedule, webhooks and runs by hand), see [Immediate sync](sync/engine.md#immediate-sync) |
| `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS` | `5` | attempts per outgoing change before it is a dead letter (1 to 20) |
| `RUNLANE_RETENTION_SYNC_RUNS_DAYS` | `30` | retention of runs, resolved conflicts three times as long; `0` = never |
| `RUNLANE_ISSUE_SYNC_ENGINE` | `1` | `0`: issue mirroring on the old service (deprecated), see [Upgrading](upgrade.md#issue-mirroring-on-the-sync-engine) |
| `RUNLANE_E2E_FAKE_SYNC` | unset | **tests only:** registers the test connector `fake` and a test route (only `playwright.config.ts` sets it); never set it in production |
| `RUNLANE_LOAD_FAKE_SYNC` | unset | **load test only** (`pnpm load:test --sync`): registers invented connectors `load-a`, ...; never set it in production |

There are no further settings: schedule, behavior for new boards and configuration live on the source; direction, mapping and conflict rule on the link. Credentials are in the vault (connections), never in the source.

**Metrics** (table in [Metrics and alerts](#metrics-and-alerts)): `runlane_sync_runs_total`, `runlane_sync_push_total`, `runlane_sync_push_dead`, `runlane_sync_conflicts_open`, `runlane_sync_link_last_success_age_seconds`, `runlane_sync_webhooks_total`. All labels are fixed (connector, kind, result); no board, link or project names.

**Diagnostics** (system diagnostics, also in the export as notice codes):

| Notice | Meaning and action |
|---|---|
| `sync_failing` | A source or link is in state `error`, or an outgoing change is a dead letter. Look at the error code on the source or link (`unauthorized`: check the token; `invalid_config`; `not_found`; `push_rejected`), then start the run; a successful manual run resets the link. The notice sends the fixed alert once over the notification channels. |
| `sync_conflicts_open` | There are open conflicts (conflict rule `manual`). Resolve them in the project UI or change the rule. |
| `sync_webhook_rejected` | At least 20 webhook calls with a wrong signature in 24 hours: wrong secret in the other system or probing. Renew the link's secret. |

**Alert rules** in `deploy/enterprise/alerts.yml`: `RunlaneSyncFailing` (runs fail, none succeeds), `RunlaneSyncStale` (a link without success for over 24 hours; only meaningful if every link has a schedule), `RunlaneSyncConflictsOpen` (over 25 open conflicts for six hours), `RunlaneSyncPushDead` (dead letters exist).

**Retention and space.** The tables `sync_runs` and `sync_conflicts` are pruned by `RUNLANE_RETENTION_SYNC_RUNS_DAYS`; `sync_items` (one row per synced element, only IDs, versions and hashes) and `sync_outbox` grow with the number of elements and are deleted with the link, source or project. The `git-files` connector keeps a bare mirror per repository under `<data folder>/sync/git-files` (plan for the space; the mirror can be rebuilt at any time). A first import of large boards creates many cards at once: start such runs at quiet times (see the load test below).

**Webhooks** need a `RUNLANE_PUBLIC_URL` that is reachable from outside; they only trigger a pull ([Webhooks](sync/webhooks.md)).

## Load test

`pnpm load:test` (script `scripts/load-test.mjs`, Node built-ins only) starts its own server instance on a free port with a temporary data directory (never 4317, 4318, 4390, 4400), fills it with a synthetic data set and runs parallel clients with a mix of loading a board, card and run lists with a cursor, opening a card, writing a comment, moving a card and an open event stream (SSE). Per request type it measures latency (p50, p95, p99), error rate and throughput, plus the server memory (RSS, from `/metrics`, else `/proc`).

```bash
flock /tmp/flutter-build.lock pnpm load:test                    # default: 10000 cards, 100000 events, 50 clients, 60 s
flock /tmp/flutter-build.lock pnpm load:test --soak 900         # soak run, watch the memory curve
flock /tmp/flutter-build.lock pnpm load:test --cards 1000 --events 5000 --clients 10 --duration 20 --restart
```

With `--sync` a sync scenario is added: invented test connectors (registered only in the load test, `RUNLANE_LOAD_FAKE_SYNC`) with `--sync-sources` (3) sources × `--sync-boards` (5) boards × `--sync-items` (1000) invented elements. The script links every board to its own new project and runs all links in waves while the board load runs (before each further wave `--sync-change` percent of the elements are changed from outside, default 5). The report gives the duration per run (p50, p95, max), the first full import, and the latency of board and open card with and without a running wave. Waves are limited to 30 runs per minute (rate limit of the run route). Failed runs appear as a warning in the report.

Options: `--cards`, `--events`, `--runs`, `--projects`, `--members`, `--clients`, `--duration`, `--soak`, `--think-ms`, `--out` (default `./load-out`, not versioned), `--p95-ms` (default 1000), `--error-rate` (default 0.01), `--strict`, `--restart`, `--self-test`. It writes `load-report.json` and `load-report.md`. The `flock` lock is required so the run neither distorts nor is distorted by other heavy jobs. On exit and on SIGINT/SIGTERM the script stops its server and deletes the temporary directory.

- **Thresholds are warnings:** p95 of read requests above 1 s and an error rate above 1 % appear as a note in the report; the exit code stays 0, with `--strict` it is 1.
- **`--restart`:** kills the server with SIGKILL in the middle of the load, restarts it and checks `/ready`, that comments confirmed (201) before the kill still exist, and that no runs stay `running` without a runner (sweep). A failure here always exits with 1.
- **Nightly in CI:** `nightly.yml` runs it with the defaults; artifact `nightly-load`.
- **No capacity promise:** the numbers are a synthetic measurement of this machine at this moment (invented data, no real agent runs). They promise nothing for other hardware, data or usage; use them to compare before and after a change and to spot memory growth.

## Attachments

Attachments are files under `<data>/attachments` (the file name is the id, mode 0600) with one row each in the `attachments` table (path, size, SHA-256). The folder holds the **files of cards** (at most 10 MB per file, 20 per card) and the **changes of a code run** (at most 2 MB per run, uploaded by the runner). Deleting old runs (`RUNLANE_RETENTION_RUNS_DAYS`) removes the files of runs; attachments stay until they or their project are deleted. **System** shows the space used per project. A reverse proxy in front of Runlane has to let requests of up to 10 MB pass.

- Deletion: retention counts orphaned files and rows, `RUNLANE_RETENTION_ORPHAN_ATTACHMENTS=1` deletes them (see [Retention](#retention)); deleting a project removes its attachment files ([Data flow](data-flow.md#deletion-paths)).
- Backup: the folder is part of the backup.
- Virus scanning is up to the operator (scanner on the data volume or on the backup). Runlane does not ship a scanner.

## Time zones and daylight saving time

Every schedule has its own time zone (IANA name, for example `Europe/Berlin`). Without one, the instance setting `timezone` applies. The process time zone (`TZ`) does not affect schedules, only timestamps in logs and messages. The image does not set `TZ` (default UTC; `tzdata` is included in the `node:22-bookworm-slim` base image); to get local times in logs, set it yourself, for example `TZ=Europe/Berlin` in `.env` or under `environment:` in Compose.

Behaviour at clock changes (cron, Vixie rule of the croner library, covered by tests in `apps/server/src/schedule/cron.test.ts`): a fixed time that is skipped in spring (02:30 on the change day) runs once right after the gap; a time that occurs twice in autumn runs once. Hourly expressions run in autumn without doubling or skipping. Day 31 skips shorter months, `29 2` only runs in leap years, `L` hits the month end.

## Health and readiness

`GET /health` is a public liveness probe. `GET /ready` returns 200 when the instance should receive traffic and 503 otherwise. It checks that the database is writable, that the data directory has enough free space, that applied migrations match the journal and, if backups are enabled, the age of the last automatic backup (older than 36 hours is a warning only). Anonymous callers only receive `{"status":"ok"}` or `{"status":"unavailable"}`; individual checks, version and revision are returned to the owner session or to a request with `Authorization: Bearer <RUNLANE_METRICS_TOKEN>`. The Docker `HEALTHCHECK` and the Compose files use `/ready` with a 30 second start period.

### Shutdown and single instance

On `SIGTERM`/`SIGINT` (including `docker compose stop`) the server shuts down in order: it stops handing out work, stops runs of the **embedded** runner, closes them as `cancelled` with reason `interrupted_by_shutdown` and queues each again as a new run (no extra attempt, the per-card daily limit is not used up). Runs of external runners are untouched; the runner reconnects after the restart. Live streams of the UI receive an `shutdown` event and are closed. Then the WAL is checkpointed, the database closed and the lock removed.

The time limit is `RUNLANE_SHUTDOWN_TIMEOUT_SECONDS` (default 25, allowed 5 to 120). After the limit, or on a second signal, the process logs the reason and exits hard with code 1. The Compose files set `stop_grace_period: 35s` (limit plus 10 seconds); raise it together with the limit.

Exactly one server runs per data directory. `serve` creates `<data>/server.lock` (pid, start time, hash of the host name) and also checks whether another process has the database open, which catches a second container on the same volume. A second server refuses to start and names the holder. A stale lock (process gone or pid reused) is taken over. `backup` and `restore` are not affected.

The image sets `RUNLANE_PORT`, `RUNLANE_HOST` and `RUNLANE_DATA` internally. Keep configuration and any credentials out of Git.

### Variable names

Every variable is named `RUNLANE_<NAME>`. The previous names `WERKBANK_<NAME>` remain a deprecated alias for at least two minor versions, so existing installations keep working. If both the new and the old name are set, the new one wins; an empty new value counts as unset. The server logs a startup warning once for each old name in use (never the value). Compose passes either spelling through. Agents see neither `RUNLANE_*` nor `WERKBANK_*`.

To rotate the vault key, stop the server, run `docker compose run --rm runlane node apps/server/src/main.ts secrets rotate`, and start the server again. If the key comes from the environment, pass the new key via `RUNLANE_MASTER_KEY_NEW` to the rotation process and update `RUNLANE_MASTER_KEY` before restarting. Retain the former key for archives encrypted with it.

## Reverse proxy

Request limits and the failed-login protection count per client address. Behind a reverse proxy set `RUNLANE_TRUST_PROXY` (old name `WERKBANK_TRUST_PROXY`) to the proxy address (`uniquelocal` in `docker-compose.vps.yml`, `loopback` for a proxy or `tailscale serve` on the same host). The server logs a one-time warning when requests carry `X-Forwarded-For` or `Forwarded` but the variable is missing.

## Browser protection: origin and cookie

- State-changing browser requests and the terminal WebSocket are accepted only when the `Origin` header matches `RUNLANE_PUBLIC_URL` or `RUNLANE_ALLOWED_ORIGINS`; the `Host` header alone does not count. A request with a session cookie and no `Origin` is rejected. Calls with `Authorization: Bearer ...` (API, runner, run tokens) are exempt.
- Without `RUNLANE_PUBLIC_URL` (local development) loopback addresses keep the same-origin, same-host rule. Set `RUNLANE_PUBLIC_URL` whenever Runlane is reachable from a network.
- With `https://` the session cookie is named `__Host-runlane_session`. A `runlane_session` cookie from an earlier version is still accepted and deleted at the next sign-in.
- The bundled `deploy/Caddyfile` answers 404 for `/metrics`; scrape metrics on the internal network. Runlane sends HSTS itself, do not add it in Caddy as well.

## Large boards and list limits

- A column with more than 100 cards first shows 50; "Show 50 more" reveals the next ones. This is a display limit of the UI; all cards stay loaded and movable.
- The overview and status badges read at most 5 pages of 200 entries (1000), the approvals list at most 200 open approvals. At the limit the UI says so ("Only the newest N entries are shown"). Older runs are reachable in the history under "Agents" via "Load more".
- The run status on board cards comes from the newest 1000 runs of the project; cards without a run in that window show no status.
