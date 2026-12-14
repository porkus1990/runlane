# Upgrading and rollback

[Operations](operations.md) · [Deutsch – Aktualisieren](../betrieb.md#aktualisieren)

1. Record the current server and runner versions. Pause automation and allow active runs to finish.
2. Create and copy an off-volume backup. Retain the matching vault key separately. Back up worktrees and local repositories separately if they contain work you still need.
3. Update the checkout to the intended release and rebuild with `docker compose up -d --build` (with the same Compose files and volume). Database migrations run at startup.
4. Rebuild and reinstall separate runners for the corresponding version using their existing tokens. Check sign-in, projects, runner reachability and a local test before resuming automation.

For rollback, stop the server and use the previous code and image with its pre-upgrade backup and matching key. Do not start the older version on a volume whose database was migrated by the newer version. Follow [Backup and restore](operations.md#backup-and-restore), keep both sets of data until verified, and resume automation only after checks pass.

The repository's [isolated alpha rehearsal](../upgrade.md#alpha-trockenlauf) uses the explicit base and candidate image names with a marked disposable directory. By default it prints the plan. A real apply requires the documented environment opt-in. The production procedure above does not require the test-only helper.
