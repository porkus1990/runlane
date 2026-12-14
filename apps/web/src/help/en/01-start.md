# Getting started

A project is a board, a card is a task, and a run is an agent's attempt at that task. A runner executes the run on the server or another machine.

## Try the demo or connect a runner

Open the [demo](/demo) to explore example data. For your first real run, create the owner account using the setup link from the server log and use the [setup wizard](/welcome). You can skip steps and return later.

1. For a hosted repository, add a token under [Settings](/settings) and use Check. See [Git connections](/help/github).
2. Check [Agents](/agents) for an online runner and the executor you want. For sign-in, see [Claude](/help/claude) or [Codex](/help/codex).
3. Create a project and link a repository, or use [Import](/import). Add a small Code card such as “Clarify local setup instructions” with acceptance criteria.
4. Choose the executor and move the card into the column that starts runs. Follow the run in the card. Answer questions and review [approvals](/approvals) when prompted.

## Review and merge

The runner uses a dedicated Git worktree and branch and executes any configured test command. On a hosted repository it opens a pull request if the run completes and the provider allows it. A local repository produces a branch without a pull request. Inspect the changes in the card or on the runner before merging.

In the card's Runs section you can refresh GitHub PR status, inspect the target branch, commit and checks, and choose a merge method. Only Merge now initiates a merge. Missing checks may also indicate missing read permissions. GitHub may truncate large diffs, and posting a PR comment publishes it on GitHub.

If a run cannot start, confirm the runner, executor, repository, dependencies and limits. [System](/system) shows local diagnostic results. An interrupted run moves the card to Waiting for you when that column exists. Continue with instructions starts another run and can resume the saved session when supported.

## Find work and review results

The inbox lists questions, approvals and blocked cards. Review filters the inbox. New task creates a card without starting a run. Open global search with **Ctrl + K** or **⌘ + K**. Favorites live in this browser.

In a card, splitting into tasks uses unchecked checklist items or a suggested set of steps. A profile adds guidance. Tool permissions still come from the card and [approval rules](/help/freigaben). An optional post-run review uses a separate research run and may incur costs.
