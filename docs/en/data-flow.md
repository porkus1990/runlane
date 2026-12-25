# Data flow and deletion paths

[Deutsch](../datenfluss.md) · [Enterprise](enterprise.md) · [Operations](operations.md#retention)

This overview describes where Runlane stores data and where it flows. It is technical documentation, not legal advice. Legal texts (privacy notice, records of processing, data processing agreements) are the operator's responsibility.

## Data categories

| Category | Content | Location | Outside recipients |
|---|---|---|---|
| Account | name, email, password hash, passkeys, OIDC subject, memberships, sessions, reset links | database (`users`, `identities`, `memberships`, `sessions`, `password_resets`) | identity provider for SSO sign-in |
| Projects and cards | projects, columns, cards, comments, history, assignments, schedules | database | Git/issue service when linked (issues, pull requests) |
| Runs and transcripts | prompts, agent output, events, cost, results | database (`runs`, `run_events`), runner data folder (`runs/`, `worktrees/`, `repos/`) | agent provider (prompt, source code, results) of the run's connection |
| Connections and secrets | provider tokens and keys | database, encrypted (vault); key in `RUNLANE_MASTER_KEY` or `master.key` | only the provider concerned |
| Audit | who did what and when (user id, action, target, counts) | database (`audit_log`) | optional export folder (`RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR`) |
| Attachments (files of cards, changes of runs, see [Operations](operations.md#attachments)) | files of cards and runs | `<data>/attachments` and a row in `attachments` | files of a card go to the runner of a run, and so to the agent and its provider |
| Notifications | event texts (title, status) | sent without storing the text; delivery log with IDs (also of the account for push), channel and error code only (30/90 days); settings, push devices and per-account choice in the database, deleted with the account | web push services, SMTP server, webhook targets as configured |
| Sync with other systems | sources (connector, configuration without secrets), discovered boards, links with mapping, per synced element only ID, versions and field hashes, conflicts (field name, hashes), runs (counters, error codes), outgoing queue (field names, keys); imported titles, texts and comments are ordinary cards in the database | database (`sync_sources`, `sync_boards`, `sync_links`, `sync_items`, `sync_conflicts`, `sync_runs`, `sync_outbox`); bare mirror per repository under `<data>/sync/git-files`; credentials and webhook secrets encrypted in the vault | the connected system (Git service, plugin target) by direction, see below |
| Backups | database, attachments, plugins, optionally the key | backup folder or external target | target of the backup hook |

Runlane sends no telemetry to its developers (checked: no analytics, tracking or error reporting services in the server code). Outbound connections go only to the connections the operator configured (GitHub, Gitea, GitLab, Google, model providers, sync sources), to notification targets and to the optional update notice. Agent CLIs on the runner talk to their own provider; that provider's retention is governed by your contract with it. Source code held by a Git service or agent provider is not deleted by deleting it in Runlane.

## External systems as sources and recipients

A sync ([Sync](sync/README.md)) only sets up data flows when the owner creates a source; without a source nothing flows. Credentials come from a connection (vault) that must be released for the project.

| Direction | What Runlane reads | What Runlane sends |
|---|---|---|
| `import` | boards and elements (title, text, status, labels, other fields, for `git-issues` optionally comments) from the system; they become cards, comments and `external_ref` (IDs, possibly an address) | read requests only, with the connection's token (board ID, `since` timestamp, page cursor) |
| `two_way` | as `import` | additionally the locally changed fields of the allowlist `writable` (e.g. title, text, status or column); for `git-issues` comments by people (capability `comments`); for `git-files` a commit to a branch or a pull request with the source's identity (default `Runlane <noreply@runlane.invalid>`), never a force push. Protected fields (Cockpit: `wer`), `system` comments (agents, imported foreign text) and runs, transcripts or source code never leave. Deletion is only passed on with `propagate_delete` and capability `delete`. |

- **Webhook intake** (`POST /api/v1/sync/hooks/:link`): comes from outside and carries data that is never taken into cards; it only checks the signature and schedules a pull. The secret is encrypted in the vault; delivery IDs for replay protection live in memory only (24 hours, at most 1000 per link).
- **Plugin connectors** run in the plugin host; they get the credentials of the chosen connection for one call only and reach the network through the server's fetcher only to the hosts the manifest names and the owner confirmed. What a plugin's target does with the data is for its operator.
- **Foreign text:** content of external systems is treated as foreign (prompt injection); the sync never starts a run. Once a person moves an imported card into a column with a trigger, the normal path applies: the content can then end up in a prompt to an agent provider.
- **Retention:** runs and error codes 30 days (`RUNLANE_RETENTION_SYNC_RUNS_DAYS`), resolved conflicts 90 days; open conflicts, elements and the outgoing queue until the link, source or project is deleted. The audit log names only IDs, counters and field names, no titles or texts. Deleting a link or source leaves the cards; deleting the project removes all sync rows of the project ([Deletion paths](#deletion-paths)). Data already at the other system or in the repository (also in branches and pull requests) is not deleted by Runlane.

## Retention periods

By default Runlane deletes nothing automatically (exceptions: the notification delivery log, the sync log and the plugin call logs with tool inputs, 30 days each, and expired event marks). The operator sets periods with `RUNLANE_RETENTION_RUN_EVENTS_DAYS`, `RUNLANE_RETENTION_CARD_EVENTS_DAYS`, `RUNLANE_RETENTION_RUNS_DAYS`, `RUNLANE_AUDIT_RETENTION_DAYS` and `RUNLANE_RETENTION_ORPHAN_ATTACHMENTS` (see [Retention](operations.md#retention)). Worktrees on runners age out after `RUNLANE_WORKTREE_DAYS` (default 14). Backups keep data until they are deleted themselves.

## Deletion paths

| What | Path | Effect |
|---|---|---|
| Remove a member | `DELETE /api/team/:id` | account, identity, memberships, sessions, reset links gone; history shows `user:deleted`; email, name and subject also replaced in audit details |
| Anonymise a member | `DELETE /api/team/:id` with `{"mode":"anonymize"}` | as above, the account row stays as "Gelöschter Nutzer" with the same id; sign-in is impossible |
| Data-subject access | `GET /api/team/:id/export` | all personal data of the member as JSON |
| Delete a project | `DELETE /api/projects/:id` with `{"confirm":"<slug>"}` | rows in all tables, attachment files, worktrees, run folders and mirror on the embedded runner |
| Periods | retention variables | see above |

Limits: backups, audit exports and data at Git services and agent providers remain and must be handled separately by the operator. External runners keep worktrees in their own data folder; project deletion does not reach them, they age out after `RUNLANE_WORKTREE_DAYS` or are removed by hand. Free text in comments, cards and prompts is not searched for names. The audit event `project.deleted` keeps the project id as proof, without contents.
