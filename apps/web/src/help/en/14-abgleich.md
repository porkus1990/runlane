# Sync with other systems

Runlane brings boards of other systems into projects: issues from GitHub, Gitea and GitLab or board files in a Git repository. Further systems come as plugins. Not checked with real accounts yet.

## Setting up

1. In [Settings](/settings), save a connection with an access token. Read access is enough for importing.
2. Under "Sync sources" create a source. Only the owner may do that. A schedule (cron, for example `*/15 * * * *`) syncs regularly, without one it only runs on request.
3. "Discover now", show the boards and link them to a new or existing project.
4. In the project under "Sync", look at the dry run and then sync. "Runlane leads" is preselected.

## Who leads

Runlane is the leading board, the sources feed it. A card belongs to Runlane: no source changes, moves or archives it by itself.

- **At once:** new entries of the source are created as cards.
- **Hints:** if the source changes something on an existing card, the card shows "New from …". You see both values and choose "Take over" or "Leave" per field. A hint blocks nothing.
- **Deleted:** if the entry disappears from the source, the card stays. You can archive or keep it.
- **Deleted stays gone:** what you archive in Runlane does not come back, not even after unlinking and linking the same board again.
- **The way back:** "Bring in only" is the default. "Bring in and report finished work back" writes your changes of the allowed fields to the source. Runlane wins there.

Nothing starts by itself. For each link you can choose an older conflict rule instead of "Runlane leads"; then the card follows the changes of the source, and entries deleted there archive the card.

## When the sync stops

If a source with a schedule has not succeeded for at least two intervals and one hour, the overview and [System](/system) show the owner its name, last success and reason. The notice disappears after the next success.
