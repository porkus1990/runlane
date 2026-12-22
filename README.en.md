# Runlane

[Deutsch](README.md)

Runlane is a self-hosted Kanban board for AI agents. Describe a task on a card, move it to the column that starts runs, and follow the agent's progress. Answer questions and review approvals in the app. For Code cards, review the result on a dedicated branch or in a pull request.

Runlane is in alpha and intended for trusted projects. The embedded runner is disabled by default. Use a separate worker without access to server files. Upgrading from Alpha 1 ends existing browser sessions. See [team access and deployment](docs/en/enterprise.md). See [security and privacy](docs/en/security.md) before running an agent.

<picture>
  <source media="(max-width: 600px)" srcset="docs/media/alpha/en/overview-390.png">
  <img src="docs/media/alpha/en/overview-1440.png" alt="Runlane project overview with synthetic sample data for Radatlas">
</picture>

[Product page and demo walkthrough](site/alpha/en.html)

**Try the sample workspace** Choose **Open sample workspace** in the account menu or visit `/practice/` in a running installation. Prepare a task, answer a question and review the result. Reloading resets the exercise. The sample project uses German example data and never connects to real services.

Existing installations use the same `WERKBANK_*` configuration names and `werkbank` Compose service.

## Start locally

Open **Runlane Start** in the [Solo package](docs/solo-install.md). Open **Runlane Runner** to set up a separate runner account with OS administrator consent, then confirm the device code for your project in the web app. Local Git checks require no model account. The Linux x64 package has passed local tests. Windows, macOS, and WSL device checks are pending.

### Docker Compose

You need Docker with Compose 2.20 or later. From a checkout:

```sh
docker compose up -d --build
docker compose logs werkbank
```

1. Open the setup link from the local log and create the owner account. Keep the link private.
2. Open [Runlane on the default port](http://localhost:4317) and select Demo from the initial project view to try sample data. A custom installation may use a different host port.
3. For a real Code run, [connect a runner](docs/en/operations.md#separate-runner) with a signed-in Claude Code or Codex CLI. The Docker image contains no agent CLI. Link a repository and add a Git connection if you want pull requests.
4. Add a Code card with a title, description and acceptance criteria. Move it into the run-triggering column. Open Runs on the card to follow the result.

`docker compose down` stops the instance while keeping its data volume. See [Operations](docs/en/operations.md) for backups and recovery.

## Documentation

- [Current capabilities and evidence](docs/alpha-status.md)
- [Operations](docs/en/operations.md), [troubleshooting](docs/en/troubleshooting.md) and [upgrading](docs/en/upgrade.md)
- [Security and privacy](docs/en/security.md)
- [Developing plugins](docs/en/plugins.md) and [contributing](docs/en/contributing.md)
- [Changelog](docs/en/changelog.md)

Runlane is [MIT licensed](LICENSE).
