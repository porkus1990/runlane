# Security and privacy

[Deutsch](../../SECURITY.md) · [Threat model (German)](../sicherheit.md)

Runlane is alpha software for trusted operators, repositories, runners and plugins. The database, attachments and encrypted connection secrets live on the system you operate. Backups and the vault key require separate protection. Repository data and card instructions go to the configured agent and provider when a run needs them. Git providers, plugin services and notification channels receive content required for the actions you enable.

Code tasks, setup and test commands use the runner user's permissions. Git worktrees isolate file changes only. Disable the embedded runner with `WERKBANK_EMBEDDED_RUNNER=0` and run the [separate runner](operations.md#separate-runner) under an unprivileged user or on another host without a shared Docker socket. Give provider tokens only the required scopes and review external actions before approval.

The local diagnostic report can be reviewed before download. Share only information you have checked. Keep logs, credentials, setup URLs, private repository URLs and personal data out of public issues.

If the hosting repository offers GitHub private vulnerability reporting under Security, use it. If that option is unavailable, ask the operator for a confidential contact route before sharing technical details. No public private contact address is provided.

An owner session is required to manage connections and automation limits, decide approvals, interrupt a run, and review or merge a GitHub pull request. Members can cancel runs on the shared board.
