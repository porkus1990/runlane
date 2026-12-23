# Sync with other systems

Runlane mirrors boards of other systems into projects: issues from GitHub, Gitea and GitLab or board files in a Git repository. Further systems come as plugins. Not checked with real accounts yet.

## Setting up

1. In [Settings](/settings), save a connection with an access token. Read access is enough for importing.
2. Under "Sync sources" create a source. Only the owner may do that. A schedule (cron, for example `*/15 * * * *`) syncs regularly, without one it only runs on request.
3. "Discover now", show the boards and link them to a new or existing project.
4. In the project under "Sync", look at the dry run and then sync.

## What applies

- **Import only** is the default. "Both directions" writes the allowed fields back.
- Nothing starts by itself and nothing is overwritten silently: if both sides change the same field, it appears in the conflict list.
- Items deleted outside archive the card, it is not deleted.

## When the sync stops

If a source with a schedule has not succeeded for at least two intervals and one hour, the overview and [System](/system) show the owner its name, last success and reason. The notice disappears after the next success.
