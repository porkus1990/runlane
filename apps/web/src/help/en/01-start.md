# Getting started

Runlane is a board whose cards are carried out by AI agents. A **project** is a board, a **card** is a task, a **run** is one attempt of an agent to complete it. Runs are executed by a **runner**: the one built into the server, or one on your own machine.

## Four steps to the first run

The [setup wizard](/welcome) leads through the same steps; each can be skipped.

1. **Owner:** on the first start you create your account with the setup link from the server log.
2. **Connection:** in [Settings](/settings), save a token of your Git provider and test it with "Check" ([GitHub, Gitea and GitLab](/help/github)).
3. **Runner:** make sure a runner can use `claude` ([Runners](/help/runner), [Claude](/help/claude)).
4. **Project:** create a project with a repository or [import](/help/import) existing ones.

## Overview and search

"Needs you" collects questions, open approvals, failures, blocked starts and finished reviews. A click on its heading in the overview hides the reviews, a second click shows them again. Cards that only sit in a waiting column (for example after an import) are listed below, collapsed under "Waiting", and are not counted. If a [sync](/help/abgleich) stops, the overview tells the owner. "New task" creates a card in the selected project without starting a run.

Open the global search with **Ctrl + K** or **⌘ + K**. The star remembers favorite projects in this browser. The search finds projects and cards by number, title, description, acceptance criteria and comments. Pick a result with the arrow keys and open it with **Enter**.

## Agents and history

In [Agents](/agents), "Active" shows running and waiting runs and "History" the earlier ones. Members see both for their projects. "Runner", with models and limits, is for the owner only. The sign-in status of Claude Code and Codex refers to the built-in runner. A model list reflects the configuration. The provider decides which models your account can use.

The history search covers stored messages and result reports. A click opens the log. Costs and token counts are only recorded as far as the executor reports them. Subscription models may have no cost data.

**Interrupt** stops a running process and moves the card to "Waiting for you" if that column exists. "Continue with instructions" starts another run. Whether the earlier session can be reused depends on the stored session and the runner. Actions already carried out remain.

Below a working run is the field **Hint for the agent**. Developers, project leads and the owner can use it to steer:

- **Use afterwards:** the agent finishes its work. Then one follow-up run starts with all waiting hints in order, before any automatic rework or review.
- **Redirect now:** the run is interrupted and continued with the hint at once. A step that has begun may be left half done; the agent is told so. With real agents an interrupted command may already have taken effect, a push for example. When the logged-in owner redirects, that click confirms it: the continuation starts once the runner has confirmed that the run ended. For everyone else, API tokens included, it waits until the owner has checked in the task, which then appears under “Needs you”. If the runner does not confirm the end, or another external action is still open, the owner always has to check.

Waiting hints are listed below the field and can be withdrawn. If the run is cancelled, fails or hits the usage limit, they start nothing; they go along when you continue. Follow-up runs count towards the daily limit and the budget. If that does not suffice, the hint stays with the reason.

## Planning tasks

"Split into subtasks" takes the open checklist items from the description and the acceptance criteria. Without a list, Runlane suggests three steps. Edit the lines before creating them. If you wish, each new card waits for the previous one. The original card remains.

An agent profile adds guidance on how to work. Permissions stay unchanged. On Code cards you can enable an additional review report. Runlane then creates a Research card after a successful run. The selected executor receives the task and the result report. This run can cost money.

## Running a card

Open a card and choose **Start run** or **Add to queue**. The card can stay in its column. A direct individual start requires all fields and completed dependencies.

Under **Project settings → Task automation**, the owner can allow an order to span multiple steps. **Save idea** creates a draft. With **Assign to agent**, Runlane remembers the task and checks when it can start. **Observe** displays the recommendation without execution. The ticket explains why it is waiting and when it will be checked.

Imports, synchronisation and bulk changes do not commission a task. This also applies to columns with triggers. An approved source needs its own rule.

A new project has the columns "Ideen" (ideas), "Bereit" (ready), "Umsetzung" (in progress), "Wartet auf dich" (waiting for you), "Review" and "Erledigt" (done). Moving a card into **"Umsetzung"** starts a run. The card needs a title and a description, a Code card also a repository in the project. If something is missing, the card stays there and gets a comment naming it. A card that waits for another one ("Dependencies") starts only when that one is in "Erledigt".

In a Code run the agent works in its own Git worktree on its own branch. Then the runner runs the test command of the project (if there is one), pushes the branch and opens a pull request. The card moves to "Review", after the merge to "Erledigt". By default, you confirm the merge yourself. Automatic merging requires explicit approval for the project, target branch and task. Runlane stops when evidence is missing or a decision is required.

The easiest way is **"Review changes"** in the card: there **"Accept and merge"** merges the pull request and completes the card, after a confirmation. If GitHub did not start the checks at all (payment, spending limit), the agent's green tests for exactly this commit are enough.

As the owner you can also merge open GitHub pull requests in the card under "Runs". Choose **"Merge"** next to "Refresh PR status", check target branch, commit and checks and pick the merge method. Only **"Merge now"** performs the merge. With running or failed checks you can check again. If no checks are visible, the read permission may be missing.

**Review changes** shows the file comparisons delivered by GitHub. GitHub may shorten large changes. "Comment on GitHub" publishes a general PR comment.

**Changes** on the run and in the card under "Runs" shows what a run changed, also for local repositories. Click a line to comment on it; **Rework** sends all comments into a follow-up run. For a local repository the branch and the command to merge it are there as well. Very large changes come without the content of the files concerned.

Which column starts runs is set in the settings of the column on the board.

## Images and files

Add files under **Attachments** on the card: with the button (on a phone camera or gallery), by dropping them, or by pasting an image from the clipboard. Allowed are PNG, JPEG, WebP, GIF, PDF, TXT, MD, CSV, JSON and LOG, up to 10 MB per file and 20 per card. Who may edit the card may attach and delete; who sees the project may read.

With the next run with a repository the files are in the folder `.runlane-attachments` of the agent's work folder. The folder is removed after the run and is not committed. Cards without a repository (action, research) do not get the files. A runner of your own has to be up to date for this.

## Repository and commands

On the board under "Settings" you link repositories and enter the setup and test command. Both need your sign-in, not an API token: the commands run on the runner with its permissions.

## Managing a project

On the board under "Settings" the owner changes the name, the description and the rules for agents; the project key stays fixed. At the bottom the project can be archived or deleted. An archived project starts no runs and is listed on the overview under "Archived projects", where you can restore it. Deleting asks for the key and removes cards, runs and logs for good; your repository stays.

## What the interface cannot do yet

- A local repository without a provider gets no pull request: the result is a branch and the card stays in "Review".

The path from the card through branch and pull request to the merge has been used with a real Claude Code and a real GitHub repository. Other Git services have only been checked with test data so far.

## Demo, Codex and diagnostics

Open the [demo](/demo) to try the interface with example data. For a real Code run you can use a signed-in [Codex runner](/help/codex). Example card: "Explain the local setup in the README". As acceptance criterion, describe which commands and prerequisites the section has to name. After the run check the diff and the checks before you merge the pull request or take over the local branch.

If the card does not start, check the notices in [System](/system) and runner, executor, queue and limits in [Agents](/agents). A stored cost of zero and missing cost data are different findings.
In a card, splitting into tasks uses unchecked checklist items or a suggested set of steps. A profile adds guidance. Tool permissions still come from the card and [approval rules](/help/freigaben). An optional post-run review uses a separate research run and may incur costs.

## Unsaved input

If saving fails, the text stays in the field, marked as not saved yet. Save it again or discard it. Comments are kept per card until they arrived, as long as the browser tab stays open.

## Changes at the same time

If another person, an agent or the sync changed the same field while you edited it, you see both versions and pick one or merge them. Changes of other fields go through without a question.

## Appearance

Under **Settings → Appearance and language** (also in the “My workspace” menu) you choose the theme: **System** follows your device, **Light** and **Dark** stay fixed. The choice applies to this browser.

## Archive

Archive a card inside the card under “More options”; “Undo” in the notice brings it straight back. Later you find it on the project board under **Filters → Show archived**, or in the global search under “Archive”. “Restore” puts it at the end of its former column and starts no run. Restoring needs the right to edit cards.

## Due dates

Set the date in the card, among the order details, under “Due”. The tile shows “Due 28 Dec”; from the day after it says “Overdue 28 Dec” in red (the time zone of your browser counts). On a project board filter under **Filters → Due date** for “Overdue” or “This week” (today until Sunday). The overview lists overdue cards apart from “Needs you”. Finished and archived cards do not count.

## Several cards at once

On a project board **Select** puts checkboxes on the tiles (mouse, finger or space bar; Escape ends it). Below the board you move the selected cards, set the priority, add or remove a label, or archive them; after archiving, “Undo” brings them back. Only cards that are selected **and** visible change, at most 200; the button shows the number. Cards with a running or waiting run are skipped when archiving, and named.

A bulk change never starts a run, not even when moving into a column that normally starts one. Move or start each card on its own for that. A one-off date that has already passed is removed when a card is restored.

## Long titles

Tiles show at most three lines, the card has the full title. During import you can edit the suggested shorter title; the original goes into the description.

## Boards and cards

A project opens its board directly. “All projects” shows every card by state: search, filter by project and move it within its project by dragging or through the card menu. A card looks the same in the side panel and on its own page. On a phone you pick one of the four states as a tab; a card can also be dragged onto a tab. Each state shows 50 cards at first.

After runs the card shows review findings and, per acceptance criterion, “Met”, “Not met” or “Unclear” with evidence; nothing is ticked automatically. “Suggest criteria” starts a run whose proposal you take over yourself.

## Without network

If the connection drops, a note at the top says so at once, with the number of waiting changes. They are sent as soon as you are online again, as long as the tab stays open. The browser asks before you close or reload it; some phone browsers do not.

A comment you sent that the server has not confirmed is kept even after closing: it is back in the card’s field, marked “Not sent yet”. It goes out only when you press “Send”. Only your account sees it in this browser, and it is deleted when you sign out, empty the field or after seven days. Other waiting changes are lost when the tab closes.
