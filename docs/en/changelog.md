# Changelog

[Deutsch](../../CHANGELOG.md)

## Unreleased

- If a repository moves to another owner or is renamed, Runlane notices and takes over the new address, open pull requests included.
- Open cards that will get another try show as queued instead of waiting for you.
- Security: `ws` raised to 8.23.4 (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525).
- A terminal for research and action cards and one more try for open points now apply to every standing order, also “up to the pull request”.
- Choosing “automatic” now starts out with all of it: merge once the tests of the agent are green.
- A merge conflict goes to the agent right away, also while checks of GitHub are running.
- Where Runlane merges by itself, it no longer waits for the checks of GitHub. The tests of the agent and the review by a second agent count; only a check that is already red goes back for rework.
- In such projects research and action cards also get a terminal and the repository if they need them. The agent does everything within its reach and only names what really takes a person.
- Cards with open points go on by themselves once their follow-up cards are done or the rules of the project allow more.
- If a card names its repository in a line such as “Repository: app”, the agent works there. Follow-up cards that started in the wrong repository go on in the right one by themselves.
- While the automation is paused, questions can be answered and approvals given; the agent goes on afterwards. Results that come in during the pause are reviewed and reworked after it.
- If a project requires the approval of a second person, Runlane no longer merges the pull requests named in a card by itself either.
- The runner removes the worktrees of a card as soon as it is merged or done instead of after a day without changes. Open changes are saved to the branch first.
- Every run has its own temporary folder. After the run the runner ends left-over processes such as test databases and removes the folder.
- A card with an order has exactly one state everywhere: on the tile, in the card, under “Needs you”, with the agents and in planning. It says in one sentence what is going on and highlights one next step: “Merge”, “Answer”, “Decide”, “Done” or “View run”. New are “Let the agent go on” with an optional note and a confirmation when “Done” cancels a working agent or leaves a pull request open, also when dragging and for several cards. Help: “Automation and states”.
- With the automation the agent also fixes the findings of the review when the goal is the pull request. The card then shows “Ready to merge”. Follow-up cards of agents are worked off as well.
- With the automation, work goes on by itself after a usage limit, a failed upload or a run that broke off. If a card names several repositories, the agent starts in the main one.
- In projects with the automation agents decide by themselves and only ask about money, legal matters, deleting data, effects outside and what cannot be undone.
- The automation goes on when project settings change, uses the allowed parallel runs and picks the matching repository itself in projects with several.
- Cards only a person can continue show "Your turn" instead of "Decision needed".
- New project rule "Merge by itself once the agent's tests are green": the automation goes all the way to the target branch, reworks findings and conflicts by itself and completes the card. It also merges and closes pull requests named in a card.
- Changed project rules no longer stop commissioned cards while the automation works off the whole project.
- A merged pull request completes the card in the automation too: it goes to "Done" at once.
- Every card with an open pull request has a "Merge" button, on the board and at the bottom of the card. If GitHub did not start the checks, the owner can merge anyway after a notice.
- Automation on means: Runlane works off all open cards of the project by itself, whatever their column and type. If an "Action" needs code changes, Runlane switches it and goes on. Missing criteria no longer stop a card when no suggestion can be made.
- With the task automation of a project switched on, Runlane takes the code cards of the ready column by itself, one after the other. Above the board it says what it works on or why nothing runs.
- A code task that was only partly completed ends with a pull request too. It says at the top what is missing. A rework that follows at once no longer makes the pull request disappear from the card.
- Tests of a project may push to repositories of their own in the temporary folder; every other target stays blocked for agents.
- Runners work for all projects in the automation again. A runner of its own per project is not needed.
- No budget entered means no cost limit everywhere: task automation starts without a budget, and runs with Claude Code or Codex no longer stop at 5 USD. The Agent SDK, which is billed per use, keeps that limit.
- Above the start button one sentence says what the agent will do; an "Action" can be switched to "Code" there. If an agent splits the work into follow-up cards, the card stays open, shows them at the top and is completed by itself once all are done. The result is at the top of completed cards too. If an "Action" needs code changes, the agent says so instead of creating cards.
- The main button of a card follows its state: "Review changes" after a finished run, "Mark as done" for results without code and cards waiting for you, "Start again" after a cancelled run. A finished card only starts over under "More options", after a confirmation. New: "Have an agent review it". Checks GitHub did not start (payment, spending limit) are shown as "did not run" instead of failed, start no rework and do not block accepting when the agent's tests were green.
- "Accept and merge" on the review page merges the pull request and completes the card in one step, after a confirmation. If GitHub did not start the checks, the agent's green tests for exactly this commit are enough. "Only complete the card" remains in the confirmation.
- When the owner starts a card again by hand after a cancelled or failed run, it starts at once; the "external action" check only remains for automatic repeats, other members and plugin calls such as e-mails.
- Model choice "Automatic" takes Sonnet for Claude when no rule matches, not the first model of the list. After a usage limit that refused the first request there is nothing to check, and with another model the new run starts at once.
- Imported cards first show what to do or what they are about; the full text of the source is folded.
- Git board files: writing back keeps the file character for character, only the real change is touched.
- Turning a link two-way (or changing its mapping or source) sends the differences at once and lists them at the card until then. Renamed boards cause neither a second project nor an error, small ones included; cards of plugin sources are recognised after the source was set up again.
- Sync follow-up: git board files move a card only if it then reads back with the status sent; unreadable cards no longer stop deleted ones from being noticed; a renamed board file keeps its project and link; pull requests closed without merging are noticed within about a minute; an import reports closed issues of known cards.
- Runlane now leads the sync (new conflict rule `runlane_leads`, the default): changes of the source to existing cards become hints you take over or dismiss; taking over never starts a run; local changes go back (a field changed on both sides only after your decision, the status belongs to Runlane), and what does not arrive is shown at the card; what you archived in Runlane stays away, also after linking again. Links with the former default `manual` are switched (migration 0013).
- Issue mirroring now runs on the sync engine (`RUNLANE_ISSUE_SYNC_ENGINE=0` keeps the old service, deprecated). It checks for news within seconds, for GitHub App connections too; links you paused stay paused.
- New links are two-way if the connector can write and the mapping has writable fields.
- Git board files: a reopened card returns to its former column; deleting can be passed on explicitly; pull requests that wait or were closed without merging are recognised, a rejected branch is not reused.
- Sync: only changed boards run, a pause holds during a run too, sources and links with errors recover on their own.
- Sync within seconds: news from Git board files appears without waiting for the schedule, local changes of two-way linked cards go back after a short quiet time. `RUNLANE_SYNC_PROBE_SECONDS` (default 10, `0` = off) controls the checking.
- Without a network, Runlane says so at once with the number of waiting changes and warns before closing. A comment that has not been sent survives closing the tab and is not stored twice when you send it.
- On phones, “All projects” shows the four states as tabs; each lane shows 50 cards at first.
- The changes of a run can be read right in Runlane, for local repositories with the branch and merge command; comments on single lines start one follow-up run together.
- Images and files on cards: add them with a button, by dropping or pasting (PNG, JPEG, WebP, GIF, PDF, text; 10 MB per file, 20 per card). Runs with a repository get the files without them ending up in commits. Runners of your own need an update for this.
- Queued cards say why they wait (project limit with the blocking card, global limit, runner busy); concurrent runs per project can be set (1 to 10, default 1).
- When a run cannot start, the card names the reason (missing repository folder, daily limit); linking a repository warns about a missing folder or a folder without a Git repository.
- Projects can be renamed, described, archived, restored and deleted in the web app. A project with an open run cannot be archived (409 `board.project_busy`).
- A project's archive can be shown, searched and restored; archiving offers “Undo”.
- Search also finds comments and can be used with the arrow keys. The database is extended once at start (migration 0009).
- Board filters are kept in the address, show the number of matches and can be reset.
- The Agents page has the tabs “Active”, “History” and “Runners”; members see the first two. Every user can set language and appearance; missing project access is named.
- Code runs that changed nothing say so on the card and on the run.
- Fixed: status of cancelled runs, a false “access revoked” message, “Reset demo” outside the demo, the login page while signed in, contrast on the import page in the dark theme.
- You can give a working agent hints: “Use afterwards” starts a follow-up once the run is done, “Redirect now” interrupts and continues with the hint. With real executors, the owner's click confirms that a command already begun may have taken effect; when someone else redirects, the owner releases the continuation under “Needs you” (migration 0010).
- Setup: a repository that had just been linked was sometimes still shown as missing for a moment.
- Due dates are visible: date on the tile, “Overdue” in red with text, filters “Overdue” and “This week”, an “Overdue” section on the overview; the date field is now among the order details.
- Several cards at once: select, move, set priority, add or remove a label, archive with undo. A bulk change never starts a run.
- Restoring cards and projects from the archive no longer starts a run whose one-off time has passed meanwhile.
- Cards can be given to people of the project, with initials on the tile and a “My cards” filter. Every account connects its own devices under “Account” and chooses “only my cards”, “all my projects” or “off”. Devices already connected move to the owner during the update (migration 0011).
- Runlane's messages on cards and in run logs appear in your own language. The language of notifications can be chosen (German by default). New projects get column names in the language of the person creating them (migration 0012).
- If the agent reports that something is still open, the run shows a yellow “Not completed” and lists it under “Still missing”; red now only means that the run failed. An approved plan that was carried out counts as done, even if follow-up cards remain open.
- Personal Cockpit sync: cards with `wann` (postponed) go to “Ideas” instead of “Waiting for you”, even if they are assigned to a person. Existing sources keep their stored rule.
- Update all runners to 0.7.0 first, then the server ([note](upgrade.md#update-runners-before-the-server)). Older runners keep working, but show no changes of a run, get no attachments and report in German only.

## 0.1.0-alpha.4 – 2026-12-24

First published version since 0.1.0-alpha.1. It also contains the changes of the local candidates alpha.2 and alpha.3 (sections below).

**Before you update** ([upgrade and rollback](upgrade.md)):

- Create a backup together with the vault key. The database is migrated on start; going back needs this backup.
- Update all runners to 0.6.0 first, then the server ([note](upgrade.md#update-runners-before-the-server)).
- The embedded runner is off by default, and existing sessions end ([deployment notes](enterprise.md)).
- Adapt your own `docker-compose.override.yml` to the service name `runlane` ([rename](upgrade.md#rename-werkbank-to-runlane)).
- Confirm already enabled plugins once; in projects with other members, release plugin tools ([note](upgrade.md#plugin-release-per-project)).

There are no prebuilt images for this version; server and worker are built from source (`docker compose up --build`).

**Changes:**

- Fixed after three real runs (issue, agent, pull request, merge): “Suggest criteria” ended in a server error; the card link in the pull request now uses the public address (`RUNLANE_PUBLIC_URL`); agents can commit on machines without a git identity. Update the runner.
- Pull requests from GitHub issues close their issue on merge (`Closes #…` instead of `Refs #…`).
- Project settings: only one field for the daily budget. The review page shows the test result in one line with expandable output.
- Fixed: cards in practice mode open again, answer buttons of questions are readable, and the start package is small again
- Dark theme with a “System / Light / Dark” switch (Settings → Appearance and language, stored per browser, default System). Card numbers and other small grey text have more contrast.
- The server also shuts down promptly while a browser keeps a spare connection open
- “Needs you” is no longer cut off in the narrow sidebar next to a two-digit counter.
- Help: explains automatic rework, the review with findings, suggested criteria and a lost runner connection.
- Project settings: the owner can now release plugin tools and connections in the interface.
- Script `scripts/migrate-compose-override.mjs` moves your own `docker-compose.override.yml` to the new service name (dry run by default).
- Integrations: every service is visibly labelled “verified” (proven with a real account) or “experimental”.
- Help: English now matches the German content; sync, token expiry, key reach, sessions, retention, project limits and plugin release are explained.
- Smaller start package: only the chosen language is loaded and the overview artwork is a separate file (255 kB down to 157 kB plus a 47 kB catalog, gzip).
- Confirmations in team and sync use the same dialog as the rest of the interface.
- The card view shows review findings, the assessment of acceptance criteria, red tests or CI, lost connections and estimated cost; criteria can be suggested and taken over.
- Card and run search use a full text index (acceptance criteria included); faster approval list and card details. The database is extended once at start (migration 0008).
- In projects with other members, plugin tools that use a connection need the owner's release (`PUT /api/projects/:id/plugin-grants`). Without it they are blocked there ([note](upgrade.md#plugin-release-per-project)).
- Plugin call logs are deleted after 30 days and with their project; database files are readable by the owner of the process only.
- Overview: cards that only wait are listed apart from "needs you"; the API reports per project whether cards may be created.
- Overview and diagnostics report a sync source without success for at least two intervals and one hour (name, last success, reason, link).
- “Needs you” (formerly Inbox) lists only questions, approvals, failures, blocked starts and finished reviews. Waiting cards sit collapsed below and are not counted.
- Runners remove the worktrees of done cards after a day (open changes are saved to the branch first) and maintain mirrors weekly with `git gc`. Update runners.
- Plan tasks can be given to real agents: without the strict budget with a soft, not guaranteed cost limit from the estimate. Runs that only report tokens get estimated costs (`usage.cost_estimated`).
- Before a rework the current target branch is merged into the card branch; the agent resolves conflicts, anything unresolved is not published but kept on `runlane-rescue/…` (`merge_conflict`). Update runners.
- The agent answers every acceptance criterion (met, not met, unclear); open ones are named clearly and nothing is ticked off automatically. `POST /api/cards/:id/criteria/suggest` asks for a proposal of criteria.
- The automatic review sees the code: it checks out the head commit of the reviewed run read-only, gets diff and test output and writes its findings into the original card; `defaults.review_rework` optionally starts one rework. Update runners.
- Red tests start an automatic rework (project setting, 0 to 5 rounds, default 2), red CI only on request (off by default); after that the card is marked as red. Rework asked for by a person no longer counts against the daily limit of the card.
- A retry tells the agent about the previous attempt (reason, summary, files, test output); mirrored GitHub/GitLab comments are part of the prompt as foreign text.
- Failures before the agent starts are retried up to three times, configuration errors are not; usage limits (`usage_limit`) continue after the reset when nothing can have been published. Update runners.
- A lost runner connection no longer ends runs after 90 s: a notice first, final after `RUNLANE_RUNNER_GRACE_MIN` (default 30 minutes). A later success of the same runner is taken over if nothing followed the run.
- A project's daily budget (`daily_budget_micros`) holds back new runs without the strict mode too; the overview names the reason (`project_budget`).
- Comments posted through the API are plain comments only (`board.comment_kind`); answers to questions go to the run. If the server refuses the follow-up run, the question or approval stays open.
- One board per project and one across all projects with dragging and filters; the side panel and the full page of a card show the same sections and actions; members with edit rights can add tasks.
- Long titles take at most three lines on a tile; the import preview suggests a shorter title and keeps the original in the description.
- When two places change the same field of a card, nothing is overwritten any more: the interface shows both versions to pick or merge (API: `expected` on `PATCH /api/cards/:id`).
- Input on cards is no longer lost: failed saves and reloads keep the text, dialogs ask before discarding, load errors no longer hide the data, and the live connection recovers after proxy errors.
- A card can pick its repository from the project. The runner reports tools it cannot find; only the required tools of the project are binding.
- Checklists keep the keyboard focus when an item is ticked.
- Browser tests run in three parallel parts with `make e2e-parallel`. Commits need a GitHub noreply address.
- Sync with other systems: sources (Git issues, board files in Git, connectors as plugins) deliver boards that are synced with projects per link, read-only or two-way, with mapping, conflict list, dry run and webhooks. Nothing starts by itself and nothing is overwritten silently. Issue sync can be moved to the new engine with `RUNLANE_ISSUE_SYNC_ENGINE=1` (default off). See [Sync](sync/README.md).
- No double execution: assignments carry an epoch, a runner without a server connection stops its agents itself, reports are kept in `outbox.jsonl` until acknowledged. Orphaned agent processes are ended at start and worktrees are locked against parallel runs. **Update runners before the server** ([note](upgrade.md#update-runners-before-the-server)).
- Runner: minimum free space and optional quota, clean-up of old worktrees and mirrors, optional limits for agent processes, "cancelled" only once the process group is gone.
- Cost, tokens and turns: the server stops running runs that exceed a limit, plus project budget and limits per project. Waiting runs expire after 14 days. Queue by priority and round-robin across projects, bounded retry of temporary failures.
- Accounts: password rules and reset link, protection against failed logins, idle timeout and session list, removing, anonymising and exporting members, optional four-eyes rule, additional OIDC checks.
- Tokens and keys: new API tokens expire, rate limit per token, global write access only with the owner's confirmation; keys can be restricted to projects; secrets from files (`<NAME>_FILE`).
- One-time workers: one token per run, `worker.sh` reads it from a file (`RUNLANE_WORKER_TOKEN_FILE`) instead of standard input, requires an image pinned by digest, network rules with an example proxy, time limit and clean-up script.
- Plugins start with a sanitised environment and a code checksum; confirm already enabled plugins once. Allowed sources can be restricted.
- Hardened containers (read-only, resource limits), `GET /ready`, orderly shutdown, downgrade protection. `backup.sh` requires `RUNLANE_SIGNING_KEY`, `restore-check.sh` requires `RUNLANE_VERIFY_KEY`.
- Browser and network: HSTS and further security headers, origin check against `RUNLANE_PUBLIC_URL` and `RUNLANE_ALLOWED_ORIGINS` (add further addresses there), outgoing calls bound to the checked IP.
- Operations: retention periods, delivery log for notifications, more metrics and alerts, request id in logs, paged lists, large boards, load test, overlap rule for schedules.
- API under `/api/v1` with an OpenAPI contract; `/api/...` stays as a deprecated alias. `GET /api/runs` and `/api/cards` are paged.
- Rename Werkbank → Runlane: `RUNLANE_*`, `@runlane/*`, Compose service `runlane`, `runlane-runner.mjs`. Old names stay valid for a transition; your own `docker-compose.override.yml` has to be adjusted ([rename](rename.md#existing-compose-installation)).
- CI: licence, bundle and coverage checks, upgrade test; unit and browser tests run as separate jobs at the same time. Release workflow for version tags.

## 0.1.0-alpha.3 · Local candidate

- Runner 0.5.0 and platform launchers. Update runners for GitHub App support and permission checks.
- Searchable settings, role-aware inbox actions, compact pagination and separately loaded pages.
- GitHub App, n8n, issue sync, versioned reference material, thread replies and alerts. Providers have been simulated.
- Additional checks before repeated delivery and after interrupted or failed CLI runs.

## 0.1.0-alpha.2 · Local candidate

- Embedded execution now requires opt-in. The upgrade revokes browser sessions. Read [deployment notes](enterprise.md) before upgrading.
- Project roles, project-bound API and runner tokens, OIDC, session controls and isolated plugin documents.
- Disposable worker profile, monitoring, encrypted recovery checks and candidate attestations.

## 0.1.0-alpha.1

- Project boards, Code, Research and Action cards, dependencies, questions, and dedicated Git worktrees for Code runs.
- Embedded and separate runners, Git connections, pull request review, and explicit GitHub merge confirmation.
- Gmail and Google Calendar plugins, approvals, notifications and audit entries.
- Docker operation and database, attachment and plugin backup and restore.
- Project overview, global search, runner and model management, and run history.
- Agent profiles, task splitting, optional post-run review and continuation with instructions.
- English and German interface catalogs and help, local demo, onboarding, and a System diagnostics view.

See [current verification and limitations](../alpha-status.md). Before updating, keep an off-volume backup, its matching vault key and the prior version. Follow [upgrading and rollback](upgrade.md). Database migrations run at startup.
