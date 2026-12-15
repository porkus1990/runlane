# Alpha 2 team pilot

[Detailed German runbook](../enterprise.md) · [Operations](operations.md)

This branch targets a controlled pilot with trusted test repositories. Use one server per trust boundary. The published Alpha 1 downloads do not include these changes. Multi-node failover, independent security review, production identity-provider testing and customer acceptance remain open.

Before upgrading, pause automation and save working branches, a database backup and its matching key separately. Test the upgrade on a copy. Existing browser sessions end. Members need explicit project grants. Existing API and runner tokens remain global until replaced. Keep the embedded runner disabled and update separate runners. Use `WERKBANK_EMBEDDED_RUNNER=1` only for isolated development. To roll back, restore the previous snapshot and its matching application version.

The server image uses the pinned pnpm binary for plugin packages and Git dependencies in a separate directory without install scripts, project npm configuration or Git lockfiles. Review plugins and their dependencies before enabling them. The Docker images no longer include npm or npx. Supply any required tools in an approved runner image.

In **Settings → Team and project access**, owners manage accounts and project assignments. Viewers can see project contents, run output and approvals. Developers edit cards and manage runs. Reviewers comment and decide project approvals, including external actions. Leads combine those permissions and manage columns. Merges and instance settings stay with the owner. Role changes and suspensions end active sessions. Sessions default to 12 hours. Use `WERKBANK_SESSION_HOURS` to change this. Set `project_id` and `expires_at` on new API tokens and restrict each worker to its intended project.

For OIDC, configure the HTTPS public origin, issuer, client ID, secret and exact owner subject in [.env.example](../../.env.example). Register the callback at `/api/auth/oidc/callback` with authorization code, PKCE S256 and client secret basic. Bind each member to its provider subject. Require MFA at the provider, configure the matching signed ACR claim and test sign-in before enabling `WERKBANK_OIDC_REQUIRED=1`. Until then local password login remains possible. Disable accounts in Runlane when offboarding. Directory sync and SCIM are unavailable.

The optional [single-use worker](../../deploy/enterprise/worker.sh) requires an approved image with an agent CLI and a dedicated network with operator-enforced egress rules. The worker exits after one acknowledged job. Its temporary files disappear. Use short-lived tokens and persist work externally before exit. The bundled worker image supports a synthetic smoke test without any real provider credentials.

Set a separate random `WERKBANK_METRICS_TOKEN` of at least 32 characters to enable authenticated Prometheus scrapes at `/metrics`. Configure [alerts](../../deploy/enterprise/alerts.yml) and verify delivery. Owners can page through `/api/audit-log/export` using the returned cursor as `after`. Archive records externally before setting `WERKBANK_AUDIT_RETENTION_DAYS`, which deletes old local audit events at startup and daily. The setting does not purge run transcripts, backups or provider data.

Schedule encrypted backups to a separate filesystem using [backup.sh](../../deploy/enterprise/backup.sh) with an absolute data path, archive directory and verified public GPG fingerprint. Keep decryption and vault keys separate. On a recovery host, use [restore-check.sh](../../deploy/enterprise/restore-check.sh) with a trusted encrypted archive and a new target directory. Rehearse recovery, check attachments and secrets, and record recovery time and snapshot age.
