# Security and privacy

[Deutsch](../../SECURITY.md) · [Threat model (German)](../sicherheit.md)

Runlane is alpha software for trusted operators, repositories, runners and plugins. The database, attachments and encrypted connection secrets live on the system you operate. Backups and the vault key require separate protection. Repository data and card instructions go to the configured agent and provider when a run needs them. Git providers, plugin services and notification channels receive content required for the actions you enable.

Code tasks, setup and test commands use the runner user's permissions. Git worktrees isolate file changes only. Disable the embedded runner with `RUNLANE_EMBEDDED_RUNNER=0` and run the [separate runner](operations.md#separate-runner) under an unprivileged user or on another host without a shared Docker socket. Give provider tokens only the required scopes and review external actions before approval.

The local diagnostic report can be reviewed before download. Share only information you have checked. Keep logs, credentials, setup URLs, private repository URLs and personal data out of public issues.

If the hosting repository offers GitHub private vulnerability reporting under Security, use it. If that option is unavailable, ask the operator for a confidential contact route before sharing technical details. No public private contact address is provided.

Only the owner can manage connections and automation limits, interrupt runs and merge pull requests. Project leads and reviewers can decide approvals and comment on pull requests in assigned projects. Developers and leads can cancel runs there and redirect a working run with a hint, which interrupts it; with real executors the continuation waits until the owner has checked what the interrupted run did outside. When the logged-in owner redirects, that counts as this check, for the interrupted shell only and only once the runner has confirmed that the run ended. See [deployment boundaries](enterprise.md).

Outgoing calls to addresses supplied by users or browsers (push services, ntfy, Git servers) resolve the name once, check every answer and connect only to the checked IP; for https the name still decides certificate and SNI. Push services must be public, Git and ntfy servers may be internal (D-200). Redirects are never followed unchecked and responses are limited in size and time.

## Changes of a run

The runner uploads the changes of a code run so that they can be read in Runlane. It produces them in a fresh repository that only borrows the objects of the mirror: without the Git configuration of the mirror, the user or the system, and without external diff or text conversion programs. Paths and lines stay text; the interface makes invisible and direction-changing characters visible, and a follow-up order quotes them as foreign text.

Known secrets and recognisable tokens are redacted. A secret that Runlane does not know and whose form it does not recognise is stored in `<data>/attachments` and therefore also in every backup. Everyone who may read the project sees the changes.

## Attachments on cards

Uploaded files count as untrusted. The server checks the type from the content, refuses SVG and HTML and limits size and number. Names are never paths: on disk a file is named by its id. It is served with `nosniff` and a CSP that runs nothing; only images are shown, everything else downloads. A runner only gets the attachments of the card of its running assignment.

The runner puts them into a folder it creates itself and follows no link of the repository there. It removes the folder after the run, also after a cancel or a restart; commits that hold it anyway are replaced before publishing. This does not stop an agent from copying content elsewhere on purpose. The order marks names and content as foreign text, which lowers the risk of injected instructions but does not rule it out.

## State of sign-in flows

Open OIDC and Google sign-ins are stored encrypted or as hashes in the database (single use, five minutes, limited per client address) and survive a restart. Details: [Enterprise use](enterprise.md).

## Configuration secrets

Secret configuration values (vault key, OIDC client secret, metrics token, owner password) can be passed as files instead of environment variables (`<NAME>_FILE`, see [Operations](operations.md#secrets-from-files)). Environment variables are visible to processes of the same user; files with mode `0400` only to the owner. With `RUNLANE_REQUIRE_EXTERNAL_KEY=1` the vault key never sits beside the database. The owner password is only needed for setup; the server warns while it is still set.

Keys and Git tokens go only to runners that are cleared for them: "Only for these projects" limits them to project-bound runners and one-time workers; "All runners" is a deliberate exception with a warning and a diagnostics notice (`secrets_all_runners`). Each release is recorded as `run.secret_released` in the audit log ([Reach of keys](enterprise.md#reach-of-keys)).

## State for enterprise use

Alpha 2 is ready for a pilot but has **not had an independent audit** and is not approved for production data without your own acceptance. Work through the [operations checklist](operations-checklist.md) before the pilot. Among other things, the following are not covered: container isolation for plugins (their `permissions` are not enforced), an encrypted automatic backup, SAML/SCIM and high availability. The known limits are under [State and known limits](enterprise.md#state-and-known-limits). Material for a review: [Architecture and acceptance](architecture-review.md).
