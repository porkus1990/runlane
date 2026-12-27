# Sync connector `git-files`

Status: package SY-7. Contract: [contract](contract.md). The connector reads board files in a Git repository and optionally writes back. Every file matching the path pattern is its own board (board id = file path); new files are found by board discovery.

## Configuration (example with invented data)

```json
{
  "repository": { "provider": "github", "owner": "example", "name": "boards" },
  "branch": "main",
  "pathPattern": "board/projects/*.json",
  "format": "json",
  "mapping": {
    "boardName": "title",
    "columns": "columns[]",
    "columnId": "id",
    "columnTitle": "title",
    "cards": "cards[]",
    "cardId": "id",
    "fields": { "title": "title", "status": "column", "priority": "priority", "wer": "wer" }
  },
  "protected": ["wer"],
  "writeMode": "pull_request",
  "author": { "name": "Runlane", "email": "noreply@runlane.invalid" }
}
```

| Field | Meaning |
|---|---|
| `repository` | Provider (`github`, `gitea`, `gitlab`), owner, name, `baseUrl` for Gitea/GitLab. Credentials come from the source's connection (field `token`). |
| `branch` | Branch to read from (default `main`). |
| `pathPattern` | Glob: `*` without `/`, `**` with `/`, `?` one character. Never outside the repository. |
| `format` | `json` only. YAML is not supported yet (it would need a new dependency). |
| `mapping` | Dot paths in the document: `boardName`, `columns`/`columnId`/`columnTitle`, `cards`/`cardId`. `fields` maps field keys to a path inside a card (`status` is the field for the column). Lists end in `[]`. Nothing is evaluated. |
| `protected` | Field keys that are never written, whatever a link allows. |
| `writeMode` | `pull_request` (default) or `direct`. |
| `author` | Commit identity, default `Runlane <noreply@runlane.invalid>`. |

Further keys (all data, nothing is executed; SY-8): `preset` (name of a preset, currently `personal-cockpit`, see [Cockpit](cockpit.md)), `mapping.cardColumn` (path of the column id in a card), `mapping.derived` (derived fields: `rules` with conditions on card fields and `$group`, `list`, `text`; `rules` with `write` may write the column back), `allowWrite` (only these field keys are writable at all), `changeLog` (history file that gets an entry in the same commit) and `boardOrder` (file that sets the order of the boards).

Mapping external fields onto card fields and columns (status values, writable/protected) lives on the link, as for every connector.

## Reading

`listBoards` lists all matching files (name from `boardName`, else the file name; columns from `columns`). `pull` returns the cards of a file; a card's version is the hash of that card alone, so changes to other cards in the same file do not change it. Files above 2 MiB are refused (`permanent`); invalid JSON or a missing card list give `invalid_config` for that board only, other boards keep running. Single unusable cards do not make the board invalid: entries that are no object, cards without an id, a second card with an id already taken (the first one counts) and cards with a field above 64 KiB are skipped; the page reports their number as `skipped`, the run counts them as `skipped_invalid`. To check a profile against a local repository (read-only, never a push): `node scripts/check-git-files-profile.mjs <path> --preset personal-cockpit`; the report holds numbers only, no card contents. Cards removed from the file are reported as deleted (`deleted: true`) by the next pull (found in the last up to 50 file versions since `since`); the engine archives the card and never deletes.

## Writing

Only with direction `two_way`; the sync engine never calls `push` otherwise. For each change the file is read again, the card is found by id and only the field is set; indentation, line ends and the final newline are kept. If the card differs from the base version meanwhile, the result is `conflict`. A derived `rules` field with `write` is written through the column: a card stays if its column already gives the value, else the column the card stood in last (from the file's history) that gives the value, else the first matching one. `write.notByDefault` (pattern) excludes titles that would give a value only for lack of a rule; `write.create` (value to title) adds a missing column at the end (profile `personal-cockpit`: `done` to "Erledigt"). Without a place, only this field is not sent. Fields in `protected` and unmapped fields are rejected with `field_not_writable`, as is the card id field. New cards get an id derived from the idempotency key; deleting takes the card out of the file, but only if the mapping sets `propagate_delete: true`. In `pull_request` mode the pull reports what waits in an open pull request and what was in one closed without merging; a closed branch is never reused or overwritten, the next change goes to a new one (`...-2`). The profile `personal-cockpit` no longer puts `updated`, `attention`, `wer`, `wann`, `check`, `runlane_card` and the column title into the text, stored sources included.

- **Pull request mode:** commit on the branch `runlane/sync/<file>-<hash>` (continuing from the open branch), then open a pull request if none is open. A branch that was already merged is rebuilt from `branch`.
- **Direct:** commit on `branch`. If the branch moved meanwhile, it reads again and retries once, then reports `conflict`.

There is never a force push. Commits are built without a working tree and without hooks; repository code is never executed.

## Operation and limits

The server keeps one bare mirror per repository under `<data folder>/sync/git-files`; the token only goes through the environment of the single `git` process, never into URLs or logs. Requires `git` (included in the server image). Limits: JSON only, formatting is reproduced from the file's indentation (files formatted very differently produce larger diffs), no webhook. The server still sees changes within seconds: it checks the state of the branch with `git ls-remote` ([Immediate sync](engine.md#immediate-sync)).
