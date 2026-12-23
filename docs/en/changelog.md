# Changelog

[Deutsch](../../CHANGELOG.md)

## Unreleased

- A card can pick its repository from the project. The runner reports tools it cannot find; only the required tools of the project are binding.
- Checklists keep the keyboard focus when an item is ticked.
- Browser tests run in three parallel parts with `make e2e-parallel`. Commits need a GitHub noreply address.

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
