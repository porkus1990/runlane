# Sync with other systems

[Deutsch](../../sync/README.md) · API: [sync API](../../api/sync.md) (German)

Runlane can mirror boards of other systems into projects without a separate interface per system. The logic for sync, conflicts, retries, permissions, log and UI exists exactly once; a **connector** only knows its own system. All examples in these docs use invented data.

## Overview

| Term | Meaning |
|---|---|
| **Connector** | Adapter with a fixed contract ([contract](contract.md)): reads boards and elements of a system and optionally writes back. Built in: `git-issues` (issues from GitHub, Gitea, GitLab) and `git-files` (board files in a Git repository). More come as plugins ([plugins](../plugins.md#sync-connectors)). |
| **Source** | One connection per instance and system: connector, configuration, access connection, schedule and the behavior for new boards (`propose` only suggest, default; `auto_create` create project and link automatically; `ignore`). Any number of sources, only the owner creates them. |
| **Board** | What a source delivers (Cockpit: one file per board; GitHub: one repository). Board discovery finds new boards and remembers their state (`proposed`, `linked`, `ignored`). |
| **Link** | Connects a board with a project. A project can have links to several boards from several sources; cards carry their origin (`external_ref`). Leads and owners of the project create links. |
| **Mapping** | Data on the link: status value to column or role, external fields to card fields (title, text, priority, labels, type, free fields), lists of writable and protected fields. **Profiles** (e.g. `personal-cockpit`) are just stored mappings. |
| **Direction** | `import`: read only, nothing is written back. `two_way`: local changes of the allowed fields go back to the system (only with capability `push`). Without a choice: `two_way` if the connector can write and the mapping has writable fields, else `import`. |
| **Conflict rule** | `runlane_leads` (default): the card belongs to Runlane, changes of the source become hints, local changes win on the way back; `manual`: the conflict is recorded and resolved in the UI; `external_wins`; `local_wins`; `latest_wins` (newer timestamp, tie: external). |

### Rules that always apply

- **Nothing starts by itself.** Synced cards never land in columns that start runs (triggers); the actor `sync:<link>` never starts a run. A mapping onto such columns needs the owner's explicit release per link (in the audit log). Text from foreign systems is foreign (prompt injection); comments arrive as `system` comments.
- **No silent overwrite.** The sync works per field with the last synced value of both sides: if only one side changed it is taken over; if both changed, the conflict rule decides. Under `runlane_leads` nothing is taken over on existing cards by itself ([engine](engine.md#runlane-leads-runlane_leads-default)). The server stores only hashes for this, never texts.
- **No echo.** What the sync writes itself is not mirrored back.
- **Deletion is careful.** Elements deleted externally raise a hint (under the other rules they archive the card), nothing is ever deleted. Locally archived cards go to the system only with capability `delete` and `propagate_delete`.
- **Protected fields** are never written (Cockpit: `wer`).
- **Permissions:** sources (with credentials) owner only; links leads and owners; read-only roles see only the status. The access connection must be released for the project.
- **Operations:** runs are jobs with a lease (no double runs, restart safe), retry with backoff, metrics, diagnostic notices, audit without contents.

## Quick start: connect Cockpit boards

1. **Connection** (Settings, Connections): type GitHub, Gitea or GitLab with an access token; read-only is enough for `import`; for `two_way` write access to contents and pull requests.
2. **Source** (Settings, "Sync sources", "Add source"): connector `git-files`, configuration
   ```json
   { "repository": { "provider": "github", "owner": "beispiel", "name": "cockpit" }, "preset": "personal-cockpit" }
   ```
   and the connection from step 1. Without a schedule it runs only on demand; a five-field cron expression (e.g. `*/15 * * * *`) syncs regularly.
3. **Discover boards** ("Discover now"). All files `board/projects/*.json` appear in the order of `board/overview.json`.
4. **Connect**: select boards, per board "As new project" or "Assign to existing project", profile `personal-cockpit`, direction `import`, conflict rule `runlane_leads`; "Connect selected" creates all in one request (all or nothing).
5. Look at the **dry run** in the project (button "Sync"), then "Sync now". Without a dry run the first run stays locked in the UI.

Details, mapping table and writing back: [Cockpit](cockpit.md), connector: [git-files](git-files.md). More Cockpits or repositories are further sources.

## Quick start: GitHub issues on the engine

Issue mirroring runs on the engine; `RUNLANE_ISSUE_SYNC_ENGINE=0` keeps the old service (deprecated) (see [Upgrading](../upgrade.md#issue-mirroring-on-the-sync-engine)): at start, sources, links and elements are created from `issue_sync` and the linked repositories without creating cards twice. Afterwards, new connections are created like any other source: connector `git-issues`, configuration `{ "provider": "github", "repositories": [{ "owner": "beispiel", "name": "app" }], "scope": "open" }`, access connection with a token. Differences from the old service: [git-issues](git-issues.md#switching-over-from-the-old-mirroring).

## Single pages

| Page | Content |
|---|---|
| [Contract](contract.md) | connector contract, pages and cursors, error classes, conformance tests |
| [Engine](engine.md) | pull, mapping, push, conflicts, dry run, execution and retry |
| [Webhooks](webhooks.md) | intake `POST /api/v1/sync/hooks/:link`, signature, replay protection, throttling |
| [git-files](git-files.md) | read board files in a Git repository and write back via pull request |
| [git-issues](git-issues.md) | issues from GitHub, Gitea, GitLab, switching from the old mirroring |
| [Cockpit](cockpit.md) | Personal Cockpit as a source, mapping, writing back, old file import |
| [User interface](ui.md) | settings "Sources", project "Sync", conflicts, origin on cards |

Operations: [variables and metrics](../operations.md#sync-with-other-systems), [data flow](../data-flow.md), [upgrading](../upgrade.md), [operations checklist](../operations-checklist.md).

## Limits

The contract has no single-element fetch: resolving conflicts and reading values page through the whole board of the link (slow for large boards). `git-files` reads JSON only, no YAML. The conflict badge in the project overview is missing (only board card and project dialog). The back-reference `runlane_card` in the Cockpit is not set by the engine on its own. Plugin connectors without a container technically have network access (the host list is enforced only through the server's fetcher). Real-time sync over persistent connections, attachments and sync between two Runlane instances are not part of the feature.
