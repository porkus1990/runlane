# Personal Cockpit as a sync source

Status: package SY-8. The boards of the Personal Cockpit (`board/projects/<slug>.json`) are connected like any other source through the [git-files](git-files.md) connector: with the source preset `personal-cockpit` and the mapping profile `personal-cockpit`. The server has no special path any more; the former import from uploaded files is a deprecated alias (see below). All examples use invented data.

## Setup

1. Create a GitHub, Gitea or GitLab connection (access token with read access; for writing back also write access to contents and pull requests).
2. Create a source (Settings, "Sources", or `POST /api/sync/sources`) with connector `git-files`:

```json
{
  "repository": { "provider": "github", "owner": "example", "name": "cockpit" },
  "preset": "personal-cockpit"
}
```

The preset sets path pattern `board/projects/*.json`, board name from `title`, columns from `columns`, cards from `cards`, the fields (`priority`, `type`, `wer`, `check`, `attention`, `wann`, `updated`, `evidence`, `source`), the board order from `board/overview.json` (list `projects`, key `slug` = file name without extension) and the history `board/log.json`. Values you set in the source win; only `protected` is always extended by `wer`.

3. Run board discovery. Boards are listed in the order of `overview.json`. Select several or all and "Connect as new projects" (`POST /api/sync/sources/:id/boards/link`) with `"profile": "personal-cockpit"`; every board becomes its own project. With `new_boards: auto_create` on the source, projects and links for new board files are created automatically with the same profile.

Any number of such sources is possible (several cockpits or repositories).

## Mapping

| Cockpit | Runlane |
|---|---|
| group titled "Erledigt..." | column with role `done` |
| group "Entscheidung..." / "Wartet auf dich", or `wer` is a person (first name, optionally "kurz") | role `waiting`, card type `action` for persons |
| card with `wann` | role `backlog` |
| all others | role `todo` |
| `title`, `priority` (`hoch`/`mittel`/`niedrig`) | title, priority |
| `type`, `check` | labels (plus `cockpit`) |
| `evidence`, `source`, other fields | card text (read only); `evidence`/`source`/`wer`/`check`/`attention`/`wann`/`updated` also as free fields |

These are the same rules as the former import (the comparison test `cockpit-upload.test.ts` checks that both give the same cards). Cards never land in columns that start runs; nothing starts by itself. A card taken out of the file is archived in Runlane, never deleted.

## Direction and writing back

The default is `import`: nothing is written back. With `two_way` only the following may be written (the connector refuses everything else with `field_not_writable`, even if a mapping allows it):

- the column (through the derived field `role`: Runlane picks the first group of the card whose title fits the role),
- a back reference field `runlane_card` (written when the card carries the free field `runlane_card`; Runlane does not set it by itself).

`wer` is never written. It says who works on a card and belongs to the Cockpit. Because `wer` also decides a card's role (persons = waiting for you), a card can keep its role after a column move in Runlane at the next read; conflict rule `manual` shows that as a conflict.

By default writing goes through a pull request branch `runlane/sync/<board>-...`; the PR also contains an entry in `board/log.json` (`kind: "Sync"`, `by: "runlane"`, only the number of cards and field names, no titles; at most 300 entries, newest first), in the same commit. Note: merging several PRs of different boards one after another can give a merge conflict in `board/log.json`; keep both entries. A log file that is not a history is never overwritten (the board change still goes through). With `"writeMode": "direct"` the commit goes to the branch without a PR, never by force push.

## Old import from files

`POST /api/cockpit-import/preview` and `POST /api/cockpit-import` keep their answers (the plugin "Personal Cockpit" must be enabled) but now send the headers `Deprecation: true` and `Link: </api/sync/connectors>; rel="successor-version"`. Internally they read the files with the same preset and mapping as the source. The plugin keeps only its permission; the server no longer imports a plugin file. See [import API](../../api/import.md).
