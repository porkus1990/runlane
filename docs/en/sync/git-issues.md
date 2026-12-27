# Sync connector `git-issues`

Status: package SY-6. contract: [contract](contract.md), engine: [engine](engine.md). The `git-issues` connector is the former issue mirroring (`issues/service.ts`) behind the generic connector contract. It is built in and listed in the connector registry next to plugin connectors.

## Source configuration

| Field | Meaning |
|---|---|
| `provider` | `github` (default), `gitea` or `gitlab` |
| `base_url` | Server address, required for Gitea and GitLab (same checks as the Git connections) |
| `repositories` | List of `{owner, name}`; one board (`owner/name`) per repository. Without a list: every repository the connection can see (the host caps that list; at 2000 entries the listing reports `truncated`) |
| `scope` | `open`: open issues only (import). `all`: also closed issues of cards that are already known (two-way) |
| `comments` | Also read the comments of issues (two-way) |

Credentials come from the connection of the source (fine-grained token); the connector never reads them itself and never puts them into an error message.

## Behaviour

- **Reading:** issues (never pull requests) with title, text, state (`open`/`closed`), labels, address, number and comments, through the existing provider functions. GitHub: ETag, `since`, pages; a long run continues through the cursor (nothing is cut silently); a host limit becomes `rate_limited` with the wait the host named, and the engine pauses the link until then. The connector keeps ETag, its own cursor and the last full pass per repository and connection in the settings (`sync.git_issues.state.*`), never reaching less far back than the engine's `since` hint; a full pass at least daily.
- **Closed issues** never create a card: they are only delivered if the issue was delivered as open before (the card then moves to the column with role `done`).
- **Writing** (`push`, only for direction `two_way`): title, text and state of an existing issue; the version of an issue is its `updated_at`, a write against a stale version answers `conflict`. Labels, address and number are not writable. The connector can create an issue, the engine does not send cards without an issue. There is no delete (capability `delete` missing). Comments go out through `addComment`.
- **Webhook** (GitHub only): signature `X-Hub-Signature-256` with the secret of the link (not the connection's), delivery id `X-GitHub-Delivery` for replay protection, only issue events name a board. Entry: `POST /api/v1/sync/hooks/:link`, see [webhooks](webhooks.md).
- **Immediate sync** (`probe`): one conditional request per repository with an ETag of its own (on GitHub a `304` does not count against the limit). At most 20 repositories per check, the rest take turns; Gitea and GitLab are asked at most once a minute per repository. What `pull` remembers is left alone. Deleted or transferred issues are only noticed by the scheduled run.
- **Capabilities:** `pull`, `push`, `comments`, plus `webhook` for GitHub.
- Issue texts are foreign: comments arrive as `system` comments with a header, nothing starts a run (actor `sync:<link>`).

## Switching over from the old mirroring

The engine is the default for issue mirroring. `RUNLANE_ISSUE_SYNC_ENGINE=0` keeps the old service (deprecated, will be removed). Repositories reached through a GitHub App are synced by the engine too: the connector gets a short-lived installation token per repository (held in memory only, never the private key); other connectors cannot use an app connection. A link you paused yourself stays paused after a restart or a change of `issue_sync`. At the first start with the engine a one-time take-over runs (marker `sync.migrated_issue_sync` in the settings, audit `sync.migrated_issue_sync` with counts):

- Every project with `issue_sync` other than `off` and each linked GitHub repository gets a link. Sources exist per connection and scope (`open` for `import`, `all` for `two_way`), schedule every five minutes as before, conflict rule `runlane_leads` (an existing link with `latest_wins` is switched once, a later choice of your own stays), direction as the setting says.
- Mapping: open goes to the column with role `backlog` (else `todo`), closed to role `done`; title, text and labels are mapped; for `two_way` title, text and state are writable.
- Every card linked to an issue (archived ones too) becomes a `sync_items` row with base values from the old state: no card is created twice, nothing is mirrored back, the first run changes nothing. Comments already read count as read. ETag, `since`, last full pass, continuation page and the pause after a limit are carried over.
- The project field `defaults.issue_sync` stays valid: a change switches the link (`off` pauses it, `import`/`two_way` creates it or moves it to the source with the matching scope). The old service skips repositories that have a link.
- `POST /api/projects/:id/issues/sync` remains as a deprecated alias (header `Deprecation: true`, `Link: ...; rel="successor-version"`), runs the project's links and answers in the old form. A delivery to a connection's old webhook address starts the links of that repository.
- Switch off again or on again (E-54): exactly one path syncs a repository at any time. With `RUNLANE_ISSUE_SYNC_ENGINE=0` the engine does not run `git-issues` links whose repository the old service syncs (project mode other than `off`): they are paused at start (note "waits for the switch-over"), running one gives 409 `sync.link_held`. The old service then syncs all repositories and gets its state from the items (what changed locally since the last sync it settles by "newer change wins"). Switching on again (variable removed) runs the take-over once more (marker `sync.issue_engine_active`): items get the old service's state as their base, cards it created get items. The old service recognises cards of the engine (`external_ref.provider: sync`) as issue cards.

Known differences from the old service (intended, caused by the engine's rules; `apps/server/src/issues/issues.test.ts` runs with and without the switch, only these places are marked `ENGINE` in it):

- `import` keeps cards up to date afterwards (the old service only created them); it never writes to the issue.
- The origin of a card is an `external_ref` with `provider: sync`, `type: git-issues`, the external id (number) and the link id instead of `github`/`issue`/`owner/name#n`.
- Comments carry the header "(external, git-issues)" instead of "on GitHub".
- Open issues never land in a column with a trigger but in the nearest safe column (rule 1 of the plan); the old service put them there.
- `runlane_leads` applies: changes of an issue do not change an existing card, they stand on the card as a hint; local changes of two-way links go back. The card event `issue_conflict` no longer exists.
- A long pass stops after 20 pages (the run reports `truncated`) and continues at that page on the next run; the number of entries read is no longer part of the interface's answer (only whether it was cut).
- Switching to `two_way` or out of a pause does not publish comments written before, as before. When a card moves into another open column the engine sends the state `open:<role>`, which the connector reads as `open`.
