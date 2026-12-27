# Upgrading and rollback

[Operations](operations.md) · [Deutsch – Aktualisieren](../betrieb.md#aktualisieren)

1. Record the current server and runner versions. Pause automation and allow active runs to finish.
2. Create and copy an off-volume backup. Retain the matching vault key separately. Back up worktrees and local repositories separately if they contain work you still need.
3. Update the checkout to the intended release and rebuild with `docker compose up -d --build` (with the same Compose files and volume). Database migrations run at startup.
4. Rebuild and reinstall separate runners for the corresponding version using their existing tokens. Check sign-in, projects, runner reachability and a local test before resuming automation.

For rollback, stop the server and use the previous code and image with its pre-upgrade backup and matching key. Do not start the older version on a volume whose database was migrated by the newer version. Follow [Backup and restore](operations.md#backup-and-restore), keep both sets of data until verified, and resume automation only after checks pass.

The repository's [isolated alpha rehearsal](../upgrade.md#alpha-trockenlauf) uses the explicit base and candidate image names with a marked disposable directory. By default it prints the plan. A real apply requires the documented environment opt-in. The production procedure above does not require the test-only helper.

## API versioning

The API is now `/api/v1/...`. The previous `/api/...` path keeps working but answers with `Deprecation: true` and a `Link` header to the successor; it stays for at least two minor versions. Move scripts and integrations to `/api/v1` step by step. Webhook URLs, the runner connection and OIDC/Google redirect URIs are unchanged; nothing has to be changed at providers. Reverse proxies must keep forwarding all of `/api/`. See [API](api.md#versioning).

## Messages in your own language (migration `system_texts`)

The migration adds the empty columns `code` and `params` to `card_comments`; it changes no existing data. Older comments and older runners keep showing German text. Update runners as well so that their log lines are translated too. Notifications stay German until the owner changes the language. Going back to the old version needs the backup from before the update.

## Notifications per account (migration with `push_devices`)

The migration creates `push_devices` and `notification_prefs` and adds `notification_deliveries.user_id`; it changes no existing data. On the first start afterwards the connected push devices move once to the oldest active owner, who hears about all cards as before. Push messages already waiting go to those devices. New: a person (`user:<id>`) is accepted as `assignee` only with access to the project. Going back to the old version needs the backup from before the update.

## Privacy lifecycle (migration `deleted_at`)

The database migration adds `users.deleted_at` (anonymisation marker, empty for all existing accounts); it runs automatically at startup. `DELETE /api/projects/:id` now requires `{"confirm":"<slug>"}` in the body and no longer an archived project. Scripts that deleted archived projects without a body must send the slug. Rolling back needs the pre-update backup.


## Notification delivery log (migration `notification_deliveries`)

The migration adds the new, initially empty table `notification_deliveries`; it runs automatically at start and changes no existing data. New from this version: notifications are retried after transient errors, and the log is pruned by default after 30 days (sent) or 90 days (failed) (`RUNLANE_RETENTION_NOTIFICATIONS_DAYS`, `0` = never). Retries can be switched off with `RUNLANE_NOTIFY_MAX_ATTEMPTS=0`. Going back to the old version needs the backup from before the update; the table stays unused in the database.

## Immediate sync

After the update the server checks active sources of the connector `git-files` every 10 seconds (`git ls-remote`) and syncs on a change and once after every start, also without a schedule. Local changes of cards in `two_way` links reach the source after a few seconds. To turn the checking off set `RUNLANE_SYNC_PROBE_SECONDS=0` or pause the source; no database migration. See [Immediate sync](sync/engine.md#immediate-sync).

## Runlane leads the sync (migration `0013`)

The migration changes data only. Links with the former default rule `manual` and `git-issues` links with `latest_wins` get `runlane_leads`: the source no longer changes an existing card by itself. Other chosen rules stay. Open conflicts stay as hints on the card; a field changed on both sides is not sent until you decide. For `git-files` sources every item is read once more and the source state of its text is remembered silently, so that the new composition of the text raises no hints. On the first start existing cards also get an origin key. Going back to the old version needs the backup from before the update.

## Sync with other systems (part of migration `0007`)

**Back up first.** The migrations run automatically at start and change no existing data; still, take and check a database backup before updating (`RUNLANE_BACKUP`, see [Backup and restore](operations.md#backup-and-restore)). Rolling back to the old version needs that backup (the server refuses to start an older version on the migrated database, see [Rollback](#rollback-after-an-update)); the new tables stay unused.

- `0007` adds the initially empty tables `sync_sources`, `sync_boards`, `sync_links`, `sync_items`, `sync_conflicts` and `sync_runs`.
- It also adds the outgoing queue `sync_outbox` (outgoing changes per element, no values).
- New: the sync log is pruned after 30 days by default (`RUNLANE_RETENTION_SYNC_RUNS_DAYS`, `0` = never). New variables: [Sync with other systems](operations.md#sync-with-other-systems).
- After the update nothing is connected and nothing runs: the owner creates sources ([Sync](sync/README.md)).

Existing links keep their direction. If on a link with direction `import` a status or field differs from the source although the connector could write and the mapping names the field writable, the card shows that this value is not sent (it is not part of the counters and tiles). A button in the card dialog turns on write-back for each such link; all differences made so far are then sent to the source.

### Issue mirroring on the sync engine

The engine (connector `git-issues`) is now the default; `RUNLANE_ISSUE_SYNC_ENGINE=0` keeps the old service (deprecated). At the first start a one-time, idempotent take-over moves the old state (linked cards, ETags, continuation, pause) into sources, links and elements without creating cards twice, without writing anything back and without a further database migration; audit `sync.migrated_issue_sync`. This includes repositories reached through a GitHub App.

- **Switch:** only the environment variable (`0` = old service); `defaults.issue_sync` per project (`off`, `import`, `two_way`) stays valid and switches the links (`off` pauses them).
- **Differences** (deliberate, from the engine's rules): `import` keeps cards up to date afterwards, origin as `external_ref` with `provider: sync`, comment header "(external, git-issues)", open issues never land in trigger columns, changes of an issue become hints on existing cards (`runlane_leads`), a long sync stops after 20 pages. Full list: [git-issues](sync/git-issues.md#switching-over-from-the-old-mirroring). Old routes (`POST /api/projects/:id/issues/sync`) stay as a deprecated alias with a `Deprecation` header.
- **Rollback:** Set `RUNLANE_ISSUE_SYNC_ENGINE=0` and restart, nothing more. At start the server hands the sync back to the old service (E-54): it syncs every repository, those with a link too, and gets its state (base values, comments) from the engine's items. The links stay, are shown as "paused" with the note "waits for the switch-over" (Settings, "Sync sources"), and the engine does not run them (running by hand gives 409 `sync.link_held`); deleting sources is not needed. Removing the variable again later makes the next start run an idempotent take-over of what the old service did meanwhile: no duplicate cards, no comments sent or read twice. Exactly one path syncs a repository at any time.

### Replacing the Cockpit import

`POST /api/cockpit-import/preview` and `POST /api/cockpit-import` (uploaded board files) keep their answer but carry the headers `Deprecation: true` and `Link: </api/sync/connectors>; rel="successor-version"`. Internally they use the same mapping as the new source (connector `git-files`, preset `personal-cockpit`). The server no longer reads a plugin file; the "Personal Cockpit" plugin must stay active for the old path. Recommendation: move scripts to a source ([Cockpit](sync/cockpit.md)).

## Members without project access (upgrade from Alpha 1)

Migration `0001_access` adds identities and memberships but assigns nobody. Former members (role `member`) can sign in afterwards but see no project. Global API tokens stay valid instance-wide.

Steps:

1. Back up before the update (see the operations guide).
2. After the start, check **Settings > System**: the notice `members_without_access` gives the number of active members (not disabled, not removed, owners excluded) who belong to no project. The diagnostics export contains only the notice code, no number and no names.
3. Under **Settings > Team and project access** the owner sees a banner. "Assign members ..." opens a dialog: choose a project and a role (viewer, developer, reviewer, lead), "Preview" shows the number, "Assign now" applies it. Alternatively set the roles member by member.
4. Via API: `POST /api/team/migrate-access` with `{ "project_id": "...", "role": "viewer", "user_ids": ["..."], "dry_run": true }` (owner session only; without `user_ids` all affected members). Repeating is harmless: someone who already belongs to the project keeps their role. The audit log gets `team.access_migrated` with role, count and IDs, without names or email addresses.

Rollback: set a member back to "No access" individually; for anything else restore the backup taken before the update (see [Rollback](#rollback-after-an-update)).

## Rename (Werkbank to Runlane)

The update changes names, not data. Everything old is still read (adjust your own
`docker-compose.override.yml` [first](rename.md#existing-compose-installation)); the full table is in
[Rename and transition](rename.md). The alias period is at least two minor versions (not before 0.3.0).

1. **Docker Compose:** the service, image and project are now `runlane`; the volumes keep their names
   (`werkbank_data`, `werkbank_caddy_data`, `werkbank_caddy_config`) so that existing data is not orphaned. Before the
   first `docker compose up -d --build` with the new version, stop the old set of containers so the port is free:
   `docker compose -p werkbank down` (without `-v`, the volumes stay). Then check `docker compose config`: the `data`
   volume must be called `werkbank_data`. To move to new volume names, take a backup first
   ([operations](operations.md)) and restore it into the new installation.
2. **Environment variables:** `WERKBANK_<NAME>` keeps working and the server warns once per name at start. When you
   edit `.env` or Compose files, use `RUNLANE_<NAME>`; the new name wins.
3. **Data folder and database:** an existing `werkbank.db` stays in use and is not renamed. A new, empty folder gets
   `runlane.db`. If both files are in the same folder the server refuses to start and names both: remove or move away the
   one you do not need. Backups containing `werkbank.db` can be restored.
4. **Sessions and tokens:** signed-in browsers stay signed in (the old cookie `werkbank_session` is read), existing
   API, worker and run tokens stay valid. New tokens start with `rl_`, `rlw_` and `rlr_`. Scripts and secret filters that
   look for the prefixes `wb_`, `wbw_` or `wbr_` must know both.
5. **Runners:** update runners first (see below). `runlane runner install --server <url>` takes over the token,
   environment file and pairing from `~/.config/werkbank-runner/`, sets up `runlane-runner.service` and removes the old
   service `werkbank-runner.service`; the folder `~/.werkbank-runner` with repos and worktrees stays in use as long as it
   is the only one. On Windows `install-runner.ps1` sets up a separate account, pairs again and removes the old task
   `Werkbank-Runner`. The release file is now called `runlane-runner.mjs`.
6. **Plugins:** your own plugins with `werkbank.plugin.json` and the field `"werkbank"` keep working and make the plugin
   host log a warning. To migrate, rename the file to `runlane.plugin.json` and the field to `"runlane"`. In plugin UIs
   `window.werkbank` stays an alias of `window.runlane`.
7. **Cloud execution:** a repository with `.github/workflows/werkbank.yml` keeps working (branches `werkbank/...`). The
   current template is `runlane.yml` and accepts both branch prefixes; to migrate, take over the new template from the
   settings and delete the old file.
8. **Browser:** language, welcome mode and favourites are taken over from the old keys.
9. **New cards** get branches `runlane/...`; existing cards and pull requests keep their branches.
10. **More than one server or runner:** server and runner may run different versions during the update (the server sends
    the credentials and restrictions of a run under both names).

Rolling back: an older version reads neither `runlane.db` nor `runlane_session`. After a rollback to `werkbank.db` (the
file was never renamed) and with the backups taken before the update it runs unchanged; the new tokens starting with `rl_`
stay valid as well because only their hash is stored.

## Password management (database migration)

The upgrade adds `users.must_change_password` and the `password_resets` table (additive, no data change). Existing members keep `must_change_password` off: they do not have to change their password and stay signed in. The new rules (at least 12 characters, no common passwords) apply only to newly set passwords; existing logins keep working. See [Passwords](enterprise.md#passwords).
## Update runners before the server

The runner protocol gained additive fields for fencing against double execution (an epoch per assignment). Update all runners first, then the server. A new runner against an older server works as before. An older runner against a new server is still served but receives `cancel` once the server has given up its run. The migration adds `runs.epoch` with default 0; runs that were already assigned stay valid. New runner variable: `RUNLANE_RUNNER_SELF_FENCE_SECONDS` (see [Operations](operations.md)).

## Plugin release per project

If members other than the owner work in a project, plugin tools that use a connection are blocked there after the update until the owner releases tools and connections: `PUT /api/projects/:id/plugin-grants` with `{"tools": ["gmail.send"], "connections": ["<connection id>"]}` (owner browser session only; empty lists withdraw the release). Affected runs start without these tools and name the reason in the run log. Installations where only the owner works are unchanged.

Migration 0008 builds the search index at start (the first start takes longer with very large data) and moves the marks of processed Stripe and webhook events into their own table. From this version on, plugin call logs older than 30 days are deleted (`RUNLANE_RETENTION_PLUGIN_CALLS_DAYS=0` keeps them).

## Rollback after an update

Do not start the older version on a database the newer version has migrated. The server detects this (database schema newer than the code), exits with code 1 and changes nothing. To roll back:

1. Stop the server.
2. Start the earlier image, but first `restore <name>` the backup taken before the update (the newer database stays in `before-restore-*`).
3. Put the matching vault key in place and verify.

`restore --force-newer` skips the backup schema check and is meant for deliberate exceptions only (for example inspecting a backup); an older server still will not start afterwards.

The maintainer workflow, verification by users and withdrawing a release are in the [Release process](release.md).
