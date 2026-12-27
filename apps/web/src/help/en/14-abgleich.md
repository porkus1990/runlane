# Sync with other systems

Runlane brings boards of other systems into projects: issues from GitHub, Gitea and GitLab or board files in a Git repository. Further systems come as plugins. Not checked with real accounts yet.

## Setting up

1. In [Settings](/settings), save a connection with an access token. Read access is enough for importing.
2. Under "Sync sources" create a source. Only the owner may do that. A schedule (cron, for example `*/15 * * * *`) syncs regularly, without one it only runs on request.
3. "Discover now", show the boards and link them to a new or existing project.
4. In the project under "Sync", look at the dry run and then sync. "Runlane leads" is preselected.

## Who leads

Runlane is the leading board, the sources feed it. No source changes, moves or archives the title, text, status, priority, labels or kind of a card by itself.

- **At once:** new entries of the source are created as cards.
- **Hints:** if the source changes something on an existing card, the card shows "New from …". You see both values with the changed spots marked and choose "Take over" or "Leave" per field. A hint blocks nothing, and taking over never starts a run.
- **Changed on both sides:** what you changed yourself is not preselected. Title, text, labels, priority and kind are only sent after your decision; "Leave" then sends your value. For the status Runlane wins at once.
- **Additional fields:** custom fields and origin details of the source are updated silently, without a hint, unless you changed them yourself.
- **Deleted:** if the entry disappears from the source, the card stays. You can archive or keep it.
- **Deleted stays gone:** what you archive in Runlane does not come back, not even after unlinking and linking the same board again.
- **The way back:** "Bring in and report finished work back" writes your changes of the allowed fields to the source, "Bring in only" writes nothing. The way back is preselected if the source can write and the profile has writable fields.
- **Not reported:** if a change does not reach the source, the card says why, for example because the source does not know the column, a pull request is still under review, the entry no longer exists there or the link only brings in. In the last case use "Turn on reporting back" under "Sync".

Nothing starts by itself. For each link you can choose an older conflict rule instead of "Runlane leads"; then the card follows the changes of the source, and entries deleted there archive the card.

## When the sync stops

If a source with a schedule has not succeeded for at least two intervals and one hour, the overview and [System](/system) show the owner its name, last success and reason. The notice disappears after the next success.
