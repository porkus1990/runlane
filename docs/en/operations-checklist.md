# Operations checklist before the pilot

[Deutsch](../betriebs-checkliste.md) · [State and known limits](enterprise.md#state-and-known-limits) · [Operations](operations.md) · [Architecture and acceptance](architecture-review.md)

This list is for operators who run Runlane (Alpha 2) in a controlled pilot. It replaces neither the operations documentation nor an independent audit; there is none yet. Every line says where the feature is described and how you check it. All host names and values are examples (`board.example.org`). Tick only what you have verified yourself and record the result in the [acceptance protocol](architecture-review.md#acceptance-protocol-template).

Commands with `docker compose` assume the shipped `docker-compose.yml` or `docker-compose.vps.yml`. The service is called `runlane`. Sections that only exist in German are marked (DE).

## 1. Layout and network

- [ ] **One instance per trust zone.** Customers or teams that do not trust each other get separate instances, runners, keys, storage and network segments (multi-tenant operation on one instance is not intended). Docs: [Access (DE)](../enterprise.md#zugriff), [Plan (DE)](../enterprise-plan.md). Check: keep an inventory instance ↔ team ↔ runner ↔ key.
- [ ] **Reverse proxy with TLS.** Caddy example in `deploy/Caddyfile` ([Reverse proxy](operations.md#reverse-proxy)). Check: `curl -sI https://board.example.org/health` returns 200; `http://` redirects to https.
- [ ] **HSTS.** Runlane sends `Strict-Transport-Security` itself as soon as `RUNLANE_PUBLIC_URL` starts with `https://` (do not add it in the proxy as well). Check: `curl -sI https://board.example.org/ | grep -i strict-transport`.
- [ ] **`RUNLANE_PUBLIC_URL`** set to the public HTTPS origin without a path and, if a second address is needed, **`RUNLANE_ALLOWED_ORIGINS`** (comma-separated, HTTPS origins only). Docs: [Browser protection](operations.md#browser-protection-origin-and-cookie). Check: browser sign-in works; a write request with a session cookie and a foreign `Origin` header (for example `https://other.example.net`) is rejected with `auth.bad_origin`.
- [ ] **`RUNLANE_TRUST_PROXY`** matching your proxy, so login protection and rate limits see the real client address. Check: the start log has no warning about `X-Forwarded-For`.
- [ ] **`/metrics` never public.** The Caddy example answers 404 there. Check: `curl -s -o /dev/null -w '%{http_code}' https://board.example.org/metrics` gives 404.
- [ ] **Port binding.** The local Docker port is bound to loopback; only the proxy is reachable from outside. Check: `ss -tlnp` on the host.

## 2. Secrets and keys

- [ ] **Secrets from files** (`<NAME>_FILE`, mode `0400`/`0600`) instead of environment variables: vault key, OIDC client secret, metrics token. Example: `docker-compose.secrets.example.yml`. Docs: [Secrets from files](operations.md#secrets-from-files). Check: no start warning about file modes; `docker compose exec runlane env | grep -i key` shows no key value.
- [ ] **External vault key.** Set `RUNLANE_REQUIRE_EXTERNAL_KEY=1` so the server refuses to start without a key outside the data volume. Docs: [Secrets from files](operations.md#secrets-from-files). Check: start without a key aborts; no `master.key` in the data directory.
- [ ] **Store the key separately** (other place and other access rights than the backup). Check: the restore test (section 8) succeeds only with the key.
- [ ] **Owner password** only for setup (`RUNLANE_OWNER_PASSWORD[_FILE]`), then remove it from the environment. Check: no warning in the start log. The setup link goes to stdout and to `setup-link.txt` (0600), never to the log.
- [ ] **No secrets in the repository, compose files or tickets.** Check: `git grep -nE 'sk-ant|ghp_|BEGIN .*PRIVATE'` in your fork.

## 3. Sign-in and accounts

- [ ] **OIDC** set up and tested, only then `RUNLANE_OIDC_REQUIRED=1`. Docs: [Corporate sign-in (DE)](../enterprise.md#firmenanmeldung) and the OIDC paragraph in [Enterprise use](enterprise.md). Set `RUNLANE_OIDC_OWNER_SUB`, if needed `RUNLANE_OIDC_ACR_VALUES` and `RUNLANE_OIDC_MAX_AGE`. Only the identity provider enforces MFA. Check: sign in a test account with and without MFA; the system diagnostics do not show `oidc_owner_unbound` after the owner's first sign-in. Not verified: behaviour with your specific IdP (the test uses a synthetic provider only).
- [ ] **Fallback account** for the owner while OIDC is new.
- [ ] **Passwords:** the rules are fixed server-side (12 characters, list of common passwords). Passwords set by an owner force a change at first sign-in. Docs: [Passwords](enterprise.md#passwords). Check: create a test member, sign in, the change is demanded.
- [ ] **Sessions:** set `RUNLANE_SESSION_HOURS` (absolute) and `RUNLANE_SESSION_IDLE_MINUTES` (idle) to your policy. Docs: [Sessions](enterprise.md#sessions). Check: Account settings show the session list.
- [ ] **Assign roles.** New members start without project access; check the roles per project (viewer, developer, reviewer, lead). Check: test with two projects and one account per role.
- [ ] **Four eyes** per project: decide (off by default). Docs: [Four eyes](enterprise.md#four-eyes).

## 4. Tokens

- [ ] **Token policy:** set `RUNLANE_TOKEN_MAX_DAYS` (default 365) and the rate limit `RUNLANE_TOKEN_RATE_PER_MINUTE` (applies per server process). Docs: [Existing API tokens](enterprise.md#existing-api-tokens-token-policy). Check: a token without `expires_at` gets 90 days; a global write token without the owner's confirmation is refused.
- [ ] **Inventory existing tokens.** The system diagnostics count tokens without expiry, global write tokens, tokens about to expire and global runner tokens (`tokens_global_runner`). Replace them with expiring, project-bound ones. Check: Settings → Runners, diagnostics without token notices.
- [ ] **Read the audit log:** `token.used` shows usage (at most once an hour per process). Docs: [Reading the audit log](enterprise.md#reading-the-audit-log).

## 5. Runners and workers

- [ ] **Switch the embedded runner off** (`RUNLANE_EMBEDDED_RUNNER=0`, off by default) and run a separate runner under an unprivileged user or on another host. Docs: [Separate runner](operations.md#separate-runner). Check: without a runner, jobs stay `queued`.
- [ ] **One-time workers** instead of permanent runners for untrusted code, with the worker profile: read-only container, no capabilities, no Docker socket, time and memory limits. Docs: [Worker operating profile](operations.md#worker-operating-profile). Check: `deploy/enterprise/check-worker.sh` (needs Docker; one run on the target host belongs in the acceptance protocol).
- [ ] **Egress through an allowlist proxy.** `--internal` network plus proxy (`deploy/enterprise/docker-compose.worker-egress.yml`), keep the allowlist small. Known limit: the runner's WebSocket connection to the server goes directly (server host in `NO_PROXY`); only Git and the agent CLI use the proxy. Check: from a worker container in the worker network a host that is not listed is unreachable (the connection attempt fails), a listed one works through the proxy.
- [ ] **Reaper:** run `deploy/enterprise/worker-reap.sh` from cron or a timer. Check: `--dry-run` lists no old containers.
- [ ] **Reach of keys** set to "Only for these projects". Docs: [Reach of keys](enterprise.md#reach-of-keys). Check: diagnostics without `secrets_all_runners`.
- [ ] **Run limits:** project upper bounds (cost, runtime, executor, tools), daily and project budget, `RUNLANE_PARKED_DAYS`. Docs: [Execution limits per project](enterprise.md#execution-limits-per-project), [Operations](operations.md#settings-reference). Check: a test run with a deliberately low limit ends with `budget_exceeded`.
- [ ] **Plugins:** install only reviewed plugins and set the source list (`plugin_sources`). There is no container isolation and `permissions` are not enforced. Docs: [Plugins](plugins.md). Check: diagnostics without `plugin_sources_open`.

## 6. Data, retention and privacy

- [ ] **Decide and set retention periods** (default: off, except the delivery log at 30 days): `RUNLANE_RETENTION_RUN_EVENTS_DAYS`, `RUNLANE_RETENTION_CARD_EVENTS_DAYS`, `RUNLANE_RETENTION_RUNS_DAYS`, `RUNLANE_AUDIT_RETENTION_DAYS`. Set `RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR` before deleting audit events. Docs: [Retention](operations.md#retention). Check: `POST /api/retention/preview` as owner (dry run, deletes nothing); diagnostics without `retention_missing`.
- [ ] **Document the data flow** (data classes, providers, regions, controllers) based on [Data flow and deletion paths](data-flow.md). Legal texts are the operator's responsibility.
- [ ] **Practise the deletion paths:** remove or anonymise a member, export personal data, delete a project. Docs: [Deletion paths](data-flow.md#deletion-paths). Check: create a test member, export, remove; afterwards no plain text remains in the history.
- [ ] **Archive the audit export** externally and read-only (`GET /api/audit-log/export`). The local database is mutable.
- [ ] **Attachments:** files of cards are stored in `<data>/attachments`; disk space and, if needed, virus scanning are planned for. Check: **System** shows the size per project.

## 7. Metrics and alerts

- [ ] **`RUNLANE_METRICS_TOKEN`** (at least 32 characters, preferably as a file) and Prometheus in the internal network. Docs: [Metrics and alerts](operations.md#metrics-and-alerts). Check: `curl -H "Authorization: Bearer $TOKEN" http://runlane:4317/metrics` in the internal network returns metrics; without the token 401/404.
- [ ] **Alert rules:** include `deploy/enterprise/alerts.yml` and test the receiver (artificial alert). Check: the test alert arrives.
- [ ] **Readiness:** use `GET /ready` for orchestration (the Docker `HEALTHCHECK` does). Thresholds `RUNLANE_READY_MIN_FREE_MB` and `RUNLANE_READY_MIN_FREE_PERCENT`. Docs: [Health and readiness](operations.md#health-and-readiness).
- [ ] **Notifications:** watch the delivery log in the diagnostics; test the channels. Docs: [Notifications](operations.md#notifications-delivery-and-retries).

## 8. Backups

- [ ] **Enable the automatic backup** and set a **target outside the volume** (`RUNLANE_BACKUP_POST_COMMAND`). Known gap: the automatic backup is unencrypted. Docs: [Backup and restore](operations.md#backup-and-restore), [Automatic backup to an external target](operations.md#automatic-backup-to-an-external-target).
- [ ] **Encrypted, signed backup** with `deploy/enterprise/backup.sh` (`RUNLANE_RECIPIENT`, `RUNLANE_SIGNING_KEY`) to a separate filesystem. Docs: [Enterprise use](enterprise.md#upgrading-and-rollback), German [External backup](../enterprise.md#externe-sicherung-und-wiederanlauf). Check: `deploy/enterprise/check-backup.sh`.
- [ ] **Restore test on an isolated host** with `RUNLANE_VERIFY_KEY` (expected fingerprint): `deploy/enterprise/restore-check.sh "$ARCHIVE" "$NEW_DIRECTORY"`. A tampered or unsigned archive must abort (test this once on purpose). Repeat monthly and before upgrades; record the duration and the age of the backup.
- [ ] **Know the downgrade protection:** a backup with a newer schema is refused by older code. Docs: [Schema version](operations.md#schema-version-and-downgrade-protection).
- [ ] **Alert on a failed backup** (`runlane_backup_failed`, rule `RunlaneBackupFailed`) tested.

## 9. Logs and containers

- [ ] **Log limits:** the compose files set `json-file` with `max-size: 10m`, `max-file: 5`. With another log driver, set limits yourself. Docs: [Logs](operations.md#logs). Check: `docker inspect --format '{{.HostConfig.LogConfig}}' <container>`.
- [ ] **Forward logs** to your central system; every line carries `reqId`. Secrets are redacted, but completeness is not guaranteed (encoded secrets are not recognised).
- [ ] **Keep container hardening on:** `read_only`, `cap_drop: ALL`, `no-new-privileges`, memory, CPU and process limits. Docs: [Container hardening](operations.md#container-hardening). Check: `deploy/enterprise/check-hardened.sh` after `docker compose up --wait`.
- [ ] **Keep images current;** base images are pinned by digest. After updates repeat the CI checks of your fork or the acceptance checks in [Acceptance on a test system (DE)](../enterprise.md#abnahme-auf-einem-testsystem).

## 10. Upgrade and rollback

- [ ] **Before every upgrade:** note the server and runner versions, pause automation, store backup and key separately. Docs: [Upgrading and rollback](upgrade.md), [Enterprise use](enterprise.md#upgrading-and-rollback).
- [ ] **Rehearse the upgrade on a copy** (`deploy/enterprise/check-upgrade.sh` with `RUNLANE_PRIOR_IMAGE`). Update runners before the server ([Update runners before the server](upgrade.md#update-runners-before-the-server)).
- [ ] **After upgrading from Alpha 1** check members and rights by hand: there is no notice and no tool for members without project access.
- [ ] **Rehearse the rollback:** start the old version with its own snapshot and matching key; never open a newer database with an older server. Docs: [Rollback after an update](upgrade.md#rollback-after-an-update).
- [ ] **Rename:** old `WERKBANK_*` variables and names keep working as aliases (start warning); move to `RUNLANE_*`. Docs: [Rename](rename.md).

## 11. Load and capacity

- [ ] **Load test** with your own numbers on the target hardware: `pnpm load:test` (source install). Docs: [Load test](operations.md#load-test). The result is a synthetic measurement without a capacity promise; record latency (p50/p95/p99), error rate and memory in the acceptance protocol.
- [ ] **One active server.** A second server on the same data directory does not start (single-instance lock). There is no high availability; agree downtime and recovery targets with the client.

## 12. Sync with other systems (only if used)

- [ ] **Sources by the owner only**, one connection per source with the smallest possible token (read-only for `import`; write rights only for `two_way`). Limit the connection's scope to the projects needed. Docs: [Sync](sync/README.md). Check: Settings → "Sync sources"; diagnostics without `secrets_all_runners`.
- [ ] **Choose direction and conflict rule deliberately:** default `import` and `manual`; `two_way` only with an allowlist of writable fields, for `git-files` in pull request mode. Check: look at the dry run of every link before the first run.
- [ ] **No trigger columns** in mappings (the release `allow_trigger_columns` only deliberately, it is in the audit log). Check: project dialog "Sync"; search the audit log for `sync.trigger_columns_allowed`.
- [ ] **Webhooks** (if used): `RUNLANE_PUBLIC_URL` is right, one secret per link, diagnostics without `sync_webhook_rejected`. Docs: [Webhooks](sync/webhooks.md).
- [ ] **Metrics and alerts:** `runlane_sync_*` are scraped, the `RunlaneSync*` rules in `deploy/enterprise/alerts.yml` are active (`RunlaneSyncStale` only if every link has a schedule). Docs: [Sync in operations](operations.md#sync-with-other-systems). Check: diagnostics without `sync_failing` and `sync_conflicts_open`.
- [ ] **Retention** of the sync log (`RUNLANE_RETENTION_SYNC_RUNS_DAYS`, default 30) fits the policy; space for the mirror under `<data>/sync/git-files` is planned. Docs: [Data flow](data-flow.md#external-systems-as-sources-and-recipients).
- [ ] **Issue mirroring on the engine** (`RUNLANE_ISSUE_SYNC_ENGINE`) only after a backup and knowing the differences; rollback: delete the sources first, then remove the variable. Docs: [Upgrading](upgrade.md#issue-mirroring-on-the-sync-engine-optional).
- [ ] **Never in production:** `RUNLANE_E2E_FAKE_SYNC` and `RUNLANE_LOAD_FAKE_SYNC` unset. Check: `docker compose exec runlane env | grep FAKE_SYNC` stays empty.
- [ ] **Plugin connectors:** only reviewed plugins from the source list; without container isolation they technically have network access (the host list is enforced only through the server's fetcher). Docs: [Plugins](plugins.md#sync-connectors).

## 13. Closing

- [ ] [Acceptance protocol](architecture-review.md#acceptance-protocol-template) filled in, residual risks accepted or fixed by operator and client.
- [ ] Contact for security reports and support route defined ([Security](security.md)).
