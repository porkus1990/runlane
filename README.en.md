# Runlane

[Deutsch](README.md)

Runlane is a self-hosted workspace for AI agents. See which tasks are running, answer questions from agents and review changes across projects.

Runlane is in alpha and intended for trusted projects. The embedded runner is disabled by default. Use a separate worker without access to server files. Upgrading from Alpha 1 ends existing browser sessions. See [team access and deployment](docs/en/enterprise.md). See [security and privacy](docs/en/security.md) before running an agent.

The signed-in workspace includes task plans, versioned project knowledge and model reports. Planned work can go to real providers too; the cost estimate per attempt is a soft limit there, and the daily and project budgets stop it like any run. Only with a strict budget (`strict_budget`) does this assignment remain blocked until an enforceable ceiling is verified. [Local verification and outstanding checks (German)](docs/umsetzungsstand.md).

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/en/home-390.png">
  <img src="docs/media/workspace/en/home-1440.png" alt="Runlane · Overview with open tasks and active agents">
</picture>

The signed-in workspace with sample data. Open the board to assign tasks or review a pull request directly on its card.

<details>
<summary>View the board</summary>

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/en/board-390.png">
  <img src="docs/media/workspace/en/board-1440.png" alt="Runlane · Project board showing tasks at each stage">
</picture>

</details>

<details>
<summary>Review changes</summary>

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/en/review-390.png">
  <img src="docs/media/workspace/en/review-1440.png" alt="Runlane · Pull request with preview, test results and outstanding checks">
</picture>

</details>

<details>
<summary>View integrations</summary>

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/workspace/en/apps-390.png">
  <img src="docs/media/workspace/en/apps-1440.png" alt="Runlane · Integrations including GitHub, Gmail and Google Calendar">
</picture>

</details>

[Tasks, project tools and settings with screenshots (German)](docs/arbeitsbereich-ansichten.md) · [Workspace and setup checks (German)](docs/workspace.md) · [Visual and functional checks (German)](docs/abnahme-live.md)

**Try the sample workspace** Choose **Open sample workspace** in the account menu or visit `/practice/` in a running installation. Prepare a task, answer a question and review the result. Reloading resets the exercise. The sample project uses German example data and never connects to real services.

Existing installations use the same `RUNLANE_*` configuration names and `runlane` Compose service.

## Assign tasks without moving cards

Project owners can preview automation rules and assign tasks in the ticket. Runlane waits for dependencies, a compatible runner and available budget, then updates the board. The order panel shows reported costs, reservations and decisions that need attention. Automation is off by default. [Setup and operator guide in German](docs/auftragsautomatik.md) · [Local checks and remaining work](docs/abnahme-automatik.md)

## Start locally

Open **Runlane Start** in the [Solo package](docs/solo-install.md). Open **Runlane Runner** to set up a separate runner account with OS administrator consent, then confirm the device code for your project in the web app. Local Git checks require no model account. The Linux x64 package has passed local tests. Windows, macOS, and WSL device checks are pending.

### Docker Compose

You need Docker with Compose 2.20 or later. From a checkout:

```sh
docker compose up -d --build
docker compose logs runlane
```

1. Open the setup link from the local log and create the owner account. Keep the link private.
2. Open [Runlane on the default port](http://localhost:4317) and select Demo from the initial project view to try sample data. A custom installation may use a different host port.
3. For a real Code run, [connect a runner](docs/en/operations.md#separate-runner) with a signed-in Claude Code or Codex CLI. The Docker image contains no agent CLI. Link a repository and add a Git connection if you want pull requests.
4. Add a Code card with a title, description and acceptance criteria. Open it and choose the project default, **Claude Code** or **Codex CLI (OpenAI)** under **Task details → Agent**. Both CLIs can be installed on the same runner. The card selection applies to the next run.
5. Select the **task ID** or **Edit** to configure the model, schedule and dependencies. Move the card into the run-triggering column and open **Runs** to follow the result. Queued and running jobs keep their original agent.

`docker compose down` stops the instance while keeping its data volume. See [Operations](docs/en/operations.md) for backups and recovery.

## Running it in a company

Version 0.1.0-alpha.4 is meant for a controlled pilot (one instance per trust zone) but has **not had an independent audit**. [State and known limits](docs/en/enterprise.md#state-and-known-limits) lists the state and the known limits; work through the [operations checklist](docs/en/operations-checklist.md) before the pilot. Material for a review is in [Architecture and acceptance](docs/en/architecture-review.md).

## Documentation

- [Current capabilities and evidence](docs/alpha-status.md)
- [Operations](docs/en/operations.md), [troubleshooting](docs/en/troubleshooting.md) and [upgrading](docs/en/upgrade.md)
- [Rename and transition](docs/en/rename.md) (Werkbank to Runlane)
- [Security and privacy](docs/en/security.md)
- [Developing plugins](docs/en/plugins.md) and [contributing](docs/en/contributing.md)
- [Changelog](docs/en/changelog.md)

Runlane is [MIT licensed](LICENSE).
