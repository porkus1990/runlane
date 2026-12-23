# Architecture and acceptance

[Deutsch: Architektur](../pruefung/architektur.md) · [Abnahmeprotokoll](../pruefung/abnahmeprotokoll-vorlage.md) · [Operations checklist](operations-checklist.md) · [Security](security.md)

Short English version of the German documents, which are more detailed and authoritative.

## Architecture

Runlane is one Node server (`apps/server`, Fastify) with one SQLite database (`packages/db`) and a static React UI (`apps/web`). It is a **single active node**; a lock in the data directory prevents a second server on the same directory. Runs are executed by a runner: the embedded runner (off by default, same rights as the server), an external runner (`apps/runner`, own host and user) or a one-time worker container. Agents are child processes of the runner and work with the rights of the runner user. Plugins are child processes of the server and work with the rights of the server user.

Trust boundaries:

1. Internet to proxy to server: the proxy ends TLS; the server checks `Origin` against `RUNLANE_PUBLIC_URL`/`RUNLANE_ALLOWED_ORIGINS` and sets security headers; `/metrics` must never be exposed.
2. Session, API token, run token: three kinds of access with different rights; every route is classified in `apps/server/src/auth/access.ts`.
3. Server to runner: runner token (long-lived) or one-time token (worker, bound to one run and project); every assignment carries an epoch so stale reports are discarded; secrets go only to runners cleared for them.
4. Runner to agent: the runner user is the boundary; limits for cost, tokens, turns and time are enforced by the server.
5. Server to plugin: sanitised environment, own working directory, digest check, source list.
6. Server to external services: user-supplied targets are resolved once, checked and pinned to the checked address.
7. Server to disk and backup: keep the vault key apart from the database (`RUNLANE_REQUIRE_EXTERNAL_KEY=1`); `deploy/enterprise/backup.sh` creates encrypted and signed backups.

## Acceptance protocol template

Use the [German template](../pruefung/abnahmeprotokoll-vorlage.md) (one per instance). It has these parts: instance and version data; result per section of the [operations checklist](operations-checklist.md) with check command and evidence; measurements (load test p50/p95/p99, error rate, memory, restore duration, backup age, results of `check-worker.sh` and `check-hardened.sh`); deviations with owner, deadline and acceptance; the decision (accepted, accepted with conditions, not accepted) with signatures. Enter only what you checked yourself; leave the rest as "not checked".
