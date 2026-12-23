# Decision template: Postgres alongside SQLite

[Deutsch](../../entscheidungen/postgres.md)

**Status: template, not decided, not implemented.** Basis is DECISIONS E-07: SQLite stays the single-node profile; for Postgres only the cut is prepared. This is a short English version of the German document, which is authoritative. All numbers were counted in the code of this branch with `grep`; effort in days or hours is deliberately not given because nothing measures it.

## Current state

- SQLite via `better-sqlite3`, accessed through Drizzle ORM. `Db` is `BaseSQLiteDatabase<'sync', ...>` (`packages/db/src/database.ts`, line 11): every query runs synchronously in the server process.
- 28 repository files and 26 schema files (both including helpers such as `index.ts`), 10 migrations (`0000` to `0009`), Drizzle dialect `sqlite`.
- One process per data directory (`apps/server/src/instance-lock.ts`). Run assignment (`claim`), runner connections (`runners/hub.ts`), login counters (`auth/login-guard.ts`) and pending sign-ins (`auth_pending`) rely on that.

## Counted figures

| Figure | Value |
|---|---|
| `repos.<repository>.<method>` call sites in `apps/server/src`, tests excluded | 485 in 78 files (883 with tests) |
| Busiest repositories | `cards` 64, `auditLog` 49, `runs` 45, `projects` 45, `settings` 40, `jobs` 40, `columns` 30 |
| `.transaction(` calls in non-test code | 19 (3 of them directly on `better-sqlite3` via `db.$client`) |
| `$client` (raw `better-sqlite3`) uses | 31 |
| Drizzle ``sql` `` fragments (dialect dependent) | 41 |

Each of the 485 call sites would need `await` and its callers become asynchronous. How many functions that touches was not counted; a type-check spike must establish it before any estimate.

## Values the operator must set first

RPO and RTO; tenants (one instance per customer as today, or several in one database, a separate and larger product decision); regions; peak load (concurrent users, runs, runners; there is no Postgres measurement, the load test HT-3 measures SQLite only); number of nodes (one server with an external database, or several behind a balancer); who runs the database. If one SQLite server is enough, the answer is "do not implement".

## The cut

1. **Asynchronous repositories:** methods return promises, `Db` becomes dialect neutral, all call sites and their callers become async. Make the repositories asynchronous on SQLite first (same behaviour), add a second dialect afterwards.
2. **Transactions:** today synchronous and process local (`claim`, counters, `loginGuard`, `auth_pending`, card insert position, deletion paths, key rotation). On Postgres each needs a deliberate isolation level, conditional updates or `SELECT ... FOR UPDATE SKIP LOCKED`. The 3 direct `better-sqlite3` transactions move to the Drizzle interface first. The lock file is replaced by a database lock only for once-only tasks (scheduler, retention).
3. **Migrations:** separate folders per dialect (`drizzle/sqlite`, `drizzle/postgres`), two Drizzle configs, schema kept per dialect or derived from one source. Existing SQLite installs keep `0000` to `0009` unchanged. A SQLite-to-Postgres transfer tool with row counts and checksums does not exist.
4. **Jobs and leases:** `jobs` already has `lease_until` and the `jobs_due` index; multi-node needs an owner, lease renewal and takeover, plus the existing fencing epoch (E-09). The runner hub is process local and needs a database notification or sticky routing.
5. **Connections and pool:** fixed pool limit per node, query timeouts, TLS, reconnect, `/ready` checks the database. Pool size follows from the measured peak load; no number is given.
6. **Backup:** `pg_dump` and/or continuous archiving with point-in-time recovery; a low RPO needs operator infrastructure. `deploy/enterprise/check-backup.sh` needs a Postgres path and must keep the signature check.
7. **Test matrix:** repository tests for `sqlite` and `postgres` (Postgres as a service container in CI), concurrency tests for `claim`, migration test per dialect (empty and upgrade), load test per dialect. Run time is not measured.

## Risks

Partial conversion (one forgotten synchronous assumption becomes a race on Postgres); two dialects double maintenance; 41 SQL fragments and 31 `$client` uses are dialect specific; operational duty for the operator; no data transfer tool; multi-node is more than a database change (hub, events).

## Recommended order (only if the operator's targets exceed SQLite)

1. Write the targets down; check whether SQLite with better backup is enough.
2. Add concurrency tests for `claim`, counters and `auth_pending` (still on SQLite).
3. Spike: dialect-neutral `Db` and async repositories, type check only, to count affected functions; estimate afterwards.
4. Move the direct `better-sqlite3` transactions and `$client` uses behind repositories.
5. Make repositories asynchronous on SQLite, behaviour unchanged.
6. Postgres schema, migration folders, CI matrix.
7. Jobs with owner and lease, hub via database notification.
8. Transfer tool and backup path, then a pilot with one operator.

Out of scope: database code changes, new packages, commitments on schedule or cost.
