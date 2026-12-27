# Sync connectors: contract

Status: package SY-1. A **connector** reads boards and items of an external system and optionally writes back. Runlane provides sync, conflicts, retries and permissions once; a connector only knows its own system. The contract lives in the package `@runlane/sync-sdk` (`packages/sync-sdk`); types for sources, links and mappings are in `packages/shared/src/entities/sync.ts`.

## Structure

A connector is a configuration schema (Zod) plus a factory (`ConnectorFactory`). `create(config)` validates the configuration and throws `SyncError('invalid_config', ...)` on failure. The result is a `Connector`:

| Method | Required | Purpose |
|---|---|---|
| `describe()` | yes | Name, version, capabilities, configuration as JSON Schema (`z.toJSONSchema`, for the form in the UI), external fields with type and writability |
| `listBoards({ cursor })` | yes | Boards of the source, paged: `{ boards: [{ boardId, name, updatedAt, columns? }], nextCursor, truncated }` |
| `pull({ boardId, cursor, since })` | yes | Items of a board, paged: `{ items: [{ externalId, version, updatedAt, fields, comments?, deleted?, review? }], nextCursor, truncated, complete? }`. `complete: true`: the pull from cursor `null` lists every item, nothing skipped; known items that are missing count as deleted. `review: { state: 'open' \| 'closed', url? }`: a proposed change waits for review or was closed without being taken over |
| `probe()` | no (not a capability) | Cheap, opaque state of the whole source (`string`, at most 1024 characters, `{ revision, boards?, own? }` with the state per board and the states that differ only by own writes, or `null`): different as soon as `listBoards` or `pull` may answer differently. One small request without side effects that uses up nothing `pull` relies on (cursor, ETag). Without the method only the schedule applies. Plugin connectors do not have it. |
| `push({ boardId, changes })` | capability `push` | Write changes, one result per change in the same order |
| `addComment(...)` | capability `comments` | Create a comment (idempotent) |
| `verifyWebhook({ headers, body })` | capability `webhook` | Check the signature; invalid means `valid: false`, never an exception |

Capabilities: `pull` (every connector), `push`, `comments`, `webhook`, `delete`. A capability without a method, or a method without a capability, is an error (`capabilityMismatches`).

## Pages, cursors, `truncated`

Pages are bounded (`SYNC_LIMITS`: 100 boards and 200 items per page, 100 changes per `push`, fields and comments up to 64 KiB, identifiers up to 512 characters). The cursor is opaque; `nextCursor: null` ends the sequence. **`truncated: true` means:** the system cut the result off and the rest cannot be reached through `nextCursor` (for example search results with an upper limit). A connector never drops anything silently; sync shows `truncated` as an error state and therefore archives nothing. `since` is a hint: a connector may return more, never less. Deletions arrive as an item with `deleted: true`.

## Changes and idempotency

Every change (`create`, `update`, `delete`) carries an `idempotencyKey` and the `baseVersion` it is based on. The same key must never apply anything twice and returns the same result. Result per change:

- `applied` with `externalId` and the new `version`, optionally `skipped`: field keys of the change the system has no place for (not written, the rest is; not an error),
- `conflict` with code `version_mismatch` (the version in the system differs; nothing was changed),
- `rejected` with a fixed code: `field_not_writable`, `invalid_value`, `not_supported`, `not_found`, `too_large`.

## Context: only what is provided

Every call gets a `ConnectorContext`:

- `fetch`: the **provided fetcher** (pinned connections, time and size limits). It is the only way to the network.
- `credentials`: credentials of the chosen connection as an opaque object.
- `logger`: identifiers, numbers and codes only.
- `now()`: the clock.
- `signal`: cancellation and deadline.

A connector must not use anything else: no own `fetch`, `http`, `net`, no environment variables, no files, no `Date.now()`, no `console`.

## Error classes

Connectors throw only `SyncError`. Sync decides about retries from the class alone:

| Class | Meaning | Retry |
|---|---|---|
| `rate_limited` | The system throttles; `retryAfterMs` (0 = no hint) | yes, after `retryAfterMs` |
| `transient` | Network, timeout, 5xx, abort | yes, with backoff |
| `unauthorized` | Credentials missing or refused | no, check the connection |
| `not_found` | Board or item does not exist | no |
| `invalid_config` | Configuration does not fit | no |
| `permanent` | Anything else that will not heal (for example 4xx) | no |

Helpers: `classifyHttpStatus(status)`, `parseRetryAfterMs(header)`, `scrubSecrets(text, credentials)`.

## Rules for connector authors

1. **Only the provided fetcher.** No own network access, no own environment.
2. **Texts are foreign.** Titles, descriptions and comments from the external system are untrusted (prompt injection). Never treat them as instructions and never copy them into error messages or logs; sync treats them like the texts of issue sync.
3. **No secrets in errors and logs.** Clean text taken from system responses with `scrubSecrets` before throwing; keep messages short (at most 500 characters).
4. **Never drop anything silently:** report cut-off results as `truncated`.
5. **Write idempotently:** same key, same effect, also for retries after an abort.
6. **Respect deadline and cancellation:** pass `ctx.signal` to `fetch`; on abort the call ends with `transient`.
7. **Write back only with reason:** only fields the system knows as writable; nothing outside the mapping.
8. Third-party connectors run only as a plugin in the plugin host (E-37), never in the server process.

## Conformance tests

Every connector calls `runConnectorContract(factory, options)` from `@runlane/sync-sdk/conformance` in its test. `factory(config)` returns `{ connector, system, fetch? }`; `system` is a control handle (`ContractSystem`) on a test double of the external system (create, change and delete boards and items, trigger failures and hangs, set an upper limit). Checked: description and capabilities, invalid configuration, complete board list and pagination without gaps or duplicates, `truncated` never silent, versions and `since`, deletions, error classes with `retryAfterMs`, cancellation and deadline, no credentials in errors and logs, `push` (idempotency, conflict, read-only fields), `comments` and `webhook`. `createFakeSystem()` and `createFakeConnector(system)` serve as the template (`packages/sync-sdk/src/conformance.test.ts`).

## Mapping

The mapping (`syncMappingSchema`) is data: status value to column role or column id, external fields to title, text, priority, labels, type or free fields, allowlist `writable`, list `protected` (always wins), `allow_trigger_columns` (off by default). Direction `import` or `two_way`, conflict rule `runlane_leads` (default), `manual`, `external_wins`, `local_wins` or `latest_wins`, behaviour for new boards `propose`, `auto_create` or `ignore`.
