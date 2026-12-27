# Sync engine: pull and mapping

Status: packages SY-3a (pull, mapping, board discovery, execution) and SY-3b (push, conflict resolution, dry run, wiring). The routes are SY-4, webhooks SY-5. connector contract: [contract](contract.md). Code: `apps/server/src/sync/engine/`.

- **Board discovery** per source (`listBoards`, paged): new boards are stored in `sync_boards` and handled by the source's behavior: `propose` (default), `auto_create` (a project with the standard columns and no triggers, plus a link with conflict rule `runlane_leads`, the direction of the source's existing links if they all agree, else `two_way` if the connector can `push` and the mapping has writable fields, else `import`) or `ignore`. Audit `sync.board_discovered` carries ids only. A truncated list is reported (`truncated`), never treated as complete.
- **Pull** per link, paged, cursor stored per page (an interrupted run resumes), `since` = start of the last complete run minus five minutes. Cards are created and changed only through the board functions under the actor `sync:<link id>`.
- **Nothing starts by itself:** the actor `sync:*` never starts a run (same as the issue sync). A column with `trigger.on_enter = start_run` is replaced by the nearest safe column unless the mapping sets `allow_trigger_columns`; even then nothing starts.
- **No silent overwrite:** per field two hashes (`e:`, `l:`) in `sync_items.base_hashes`. One side changed: taken over. Both changed (for the default `runlane_leads` see the section below): `manual` records a conflict (hashes only, the card stays), `external_wins` / `local_wins` / `latest_wins` decide at once (tie: external).
- **No echo:** after each write the local base hash is the card's state, so the sync's own writes never count as local changes. The push never forwards changes by `sync:*`.
- **Deleting is careful:** under the other rules an externally deleted item archives its card (events `archived`, `sync_deleted`); cards are never deleted. Protected fields only affect writing outwards (push), not pulling.
- **Foreign text:** comments arrive as `system` comments marked as external; the origin (source, board, link, external id, optional http(s) `url`) is stored in the card's `external_ref`. Equal external ids from two boards in one project never collide (items are keyed per link).
- **Execution:** jobs of type `sync.run` with a lease, at most one run per link and per source, `RUNLANE_SYNC_MAX_PARALLEL` overall (default 2), due times in `next_run_at` (cron schedule of the source), `recover()` closes open runs as `failed` after a restart. `rate_limited` waits `retryAfterMs`, `transient` retries with backoff and jitter, `unauthorized`, `invalid_config`, `not_found` and `permanent` set the link or source to `error` and send the fixed alert `sync_failing` once.
- **Operations:** variable and metrics in [Operations](../operations.md); diagnostic notices `sync_failing` and `sync_conflicts_open`.

## Immediate sync

The schedule stays as the safety net. Next to it (`sync/engine/live.ts`):

- **Checking.** Every `RUNLANE_SYNC_PROBE_SECONDS` (default 10, 5 to 3600, `0` = off) each active source whose connector has `probe` is asked for its state (`git-files`: `git ls-remote` of the branch; `git-issues`: conditional requests per repository). If the answer names the state per board, only the links of changed boards run, and an own push causes no further run. In pull request mode the `runlane/sync/*` branches count too; the state of an open pull request is asked at most once a minute. Sources and links in state `error` stay watched (except for `unauthorized` and `invalid_config`), with a schedule they are also retried without `probe` after a growing pause (5 to 60 minutes), and recover on their own. A run never lifts a pause; after pausing nothing is sent any more. Never more than one check per source, time limit 30 seconds.
- **Triggering.** A new state starts board discovery and every active link of the source. What cannot start now (the link is running, `RUNLANE_SYNC_MAX_PARALLEL` reached, the host asked to wait) is caught up. An unchanged state creates no run. After a server start every source is synced once; new or re-activated links run by themselves, also without a schedule.
- **Failures** of a check only lengthen the pause (backoff with jitter, at most ten minutes, `retryAfterMs` counts); source and link keep their state.
- **Way back.** When somebody changes a linked card of a `two_way` link in Runlane (or comments on it), the link runs after two quiet seconds (at most ten), but only if there really is something to send. Changes by the sync itself (`sync:*`) do not count. This also applies with `0`.
- **Credentials** are read by the check at most once per hour and connection (again after each change of the connection); the audit entry `secret.used` with purpose `sync.probe` is written only then.
- **Without `probe`** (plugin connectors) the schedule and webhooks apply.

## Push (direction `two_way`, capability `push`)

After the pull of a `two_way` link the engine finds local changes and hands them to `connector.push` (its own run of kind `push`, so errors and counters show apart from the pull).

- **Detection.** Per field: current card value differs from the local base hash (`l:<field>`) means a local change. The engine's own writes (actor `sync:*`) are already in the base and never count (no echo: two runs in a row change nothing). Column to external status uses the reverse mapping: only a status that a pull maps back to exactly that column; otherwise the status is not sent (counter `unmapped_status`).
- **Allowed fields only.** Only fields `isFieldWritable` lets through are sent (allowlist `writable`, `protected` wins). Protected and non-writable fields never leave, even if the mapping lists them twice.
- **One change per item** with an idempotency key built from link, item, fields, their base hash and current hash; the same local change always has the same key, a replay never applies twice. The base version is the last external version seen.
- **Outbox** `sync_outbox` (part of migration `0007`, one open row per item, no values: fields, key, attempts, next attempt, error code), restart-safe. Result per change: `applied` updates base and version; `conflict` (the external side changed meanwhile) keeps the row, the run reads the board again and applies the conflict rule, then sends once more (counters `repulled`, `push_conflict`); `rejected` is final (row `rejected`, fixed code `push_rejected_<code>`, run `failed` with `error_code = push_rejected`, no retry; only a new local edit creates a new key).
- **Retry.** `transient` and `rate_limited` of a whole call cost one attempt per change, with the same backoff as the pull (`backoffMs`, base 30 s, at most one hour; `rate_limited` waits `retryAfterMs`). After `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS` attempts (default 5) the row becomes `dead` (dead letter), audit `sync.push_dead` (ids and code only), alert `sync_failing`, diagnostic notice `sync_failing`, metric `runlane_sync_push_dead`. A manual run ("run now") gives dead changes a fresh start. Other error classes of a call (`unauthorized`, `permanent`, ...) end the run like in the pull and set the link to `error`.
- **Open conflicts:** except under `runlane_leads`, an item with an open conflict is not sent until a person has decided (`skipped_conflict`).
- **Comments** (`addComment`) only with capability `comments`: comments by people (actor `user:*`, kind `comment`) written after the card was linked, once each. `system` comments (agents, imported foreign text) never leave.
- **Deleting.** A locally archived card is passed on (`op: delete`) only if the connector has `delete` **and** the mapping sets `propagate_delete: true` (default: off). A card archived because of an external deletion is never reported back.
- **Metric** `runlane_sync_push_total{connector,result}` with `result` = `applied`, `conflict`, `rejected`, `retry`, `dead`.

## Runlane leads (`runlane_leads`, default)

The card belongs to Runlane: the source never changes, moves or archives an existing card. New items become cards as usual.

- **Hints.** A change of title, text, priority, labels, type or status in the source opens a row in `sync_conflicts` (hashes only). It blocks nothing but the sending of its field. The state counts as seen at once: once kept it is not reported again, a further change refreshes the open hint, and it closes when both sides are equal. If only the source's earlier value of a field is unknown (for example because it composes the field differently after an update), it is remembered silently.
- **Origin data** (`custom:*`) is updated silently without a local change and left alone with one; neither raises a hint.
- **Vanished item:** one `deleted` hint, the card stays, nothing is sent to the item. If it returns, the hint closes. With `complete: true` from a connector, an item no longer listed counts as vanished too.
- **Both sides changed** (`two_way`). Title, text, priority, labels and type: a hint, and the field is not sent until someone decides (other fields are). Keeping then sends the card value, taking over uses the source's. The status belongs to Runlane: it is sent, and a comment on the card names the replaced status.
- **Deciding** (take over or keep) checks right before that card and source still show what the dialog showed (`seen`, otherwise 409 `sync.hint_stale`). Taking over never starts a run: with a title or text taken over a waiting start of the card is withdrawn, cards waiting for the card do not start.
- **Not reported.** What does not reach the source (no matching status, refused, not deliverable, open in a pull request or closed without merge, item vanished, link reads only) is shown at the card. After a pull request closed without merge only a new local change sends again. Back in an earlier column, the status the source had there is sent.
- **Recognising cards.** Cards carry an origin key (`git-files`: host, repository, branch, file; `git-issues`: provider, address, repository; otherwise the source itself). A source set up anew takes them up again, as well as cards of the former Cockpit import in the same project and older cards without a key whose source was deleted (connector, board, ID). A card still attached to another link is not taken over.
- **Returning items.** A card the sync archived itself (former conflict rules) comes back; cards archived by people do not.
- **Passing on a deletion** (`propagate_delete`): it goes through even if the source changed in the meantime.
- **Reading back.** The state just sent raises no hint, even if the source reads derived values differently or does not show the change yet (open pull request).
- **Linking again.** Linking a board of the same source to the project again reuses the cards already there, archived ones included (counters `adopted`, `skipped_archived`).

## Conflicts

Rules (per link): `runlane_leads` (default, see below), `manual` (entry in `sync_conflicts`, hashes only, never texts; the card stays, nothing is overwritten), `external_wins`, `local_wins` (the local value stays and is sent), `latest_wins` (external `updatedAt` against the card's `updated_at`, tie: external). Conflicts arise in the pull (both sides changed the same field differently) and through the `conflict` result of a push, which triggers a new pull.

**Resolving** (`resolveConflict`, the route writes the audit entry): the engine reads the card and the external item again (a pull of the board, the contract has no single-item call; this can take a while on big boards) and applies the choice. `external`: write the value to the card (as `sync:<link>`, event `sync_conflict_resolved` with the person as actor). `local`: the external state counts as seen; on a `two_way` link and a writable field the local value is sent at once, so both sides are equal afterwards; on an `import` link or a non-writable field the local value stays local only. The conflict becomes `resolved`. Not resolvable (card archived, item gone externally or changed again) gives `409 sync.cannot_resolve`, the conflict stays open. If a run of the link is in progress, `409 sync.busy`.

## Dry run

`previewLink(linkId, {limit})` reads the board like a pull (the cursor is not stored, up to 100 pages, otherwise `truncated`) and computes the planned changes read-only: `create`, `update`, `archive`, `conflict` (field names, no values) and `push` (local changes a run would send). At most `limit` entries (the route: 200), titles cut to 200 characters, `total` counts all. Nothing is written (cards, items, runs, conflicts, outbox and events stay unchanged, tested). The per-field decision is the pull's (`preview.ts`).

## Wiring

`modules/sync-engine.ts` registers the connector registry (SY-9, `sync/registry.ts`) with the engine and sets `ctx.sync` (`sync/services.ts`: `runNow` starts the run in the background and answers once the run is recorded; `discover`, `previewLink`, `resolveConflict`; registry with `list`, `get`, `profile`). The SY-4 routes no longer answer 503. Mapping profiles (`sync/profiles.ts`) come with the built-in connectors (`git-issues`, `git-files` with `personal-cockpit`); `registerSyncProfile` is for tests and test connectors. In tests, register a fake as a built-in connector (`syncRegistry(ctx).registerBuiltin(...)`).
