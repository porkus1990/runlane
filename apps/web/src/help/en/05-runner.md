# Runners

The embedded runner runs in the server process. A separate runner opens its own outbound connection to the server. It needs Git, Node 22.18 or later, and a supported agent CLI accessible to its user.

## Connect a separate runner

1. In [Settings](/settings) → Runners, generate a unique token. It is shown once.
2. Build the runner from the checkout with `pnpm --filter @werkbank/runner build`. Copy `apps/runner/dist/werkbank-runner.mjs` to the target machine.
3. On Linux or WSL with systemd enabled, run:

```bash
node werkbank-runner.mjs runner install --server https://werkbank.example.org
systemctl --user status werkbank-runner
```

The installer prompts for a token or reads `WERKBANK_RUNNER_TOKEN`. It stores the token in `~/.config/werkbank-runner/token`. The service captures the installer's PATH and Node location, so reinstall after changing them. Set service environment variables in `~/.config/werkbank-runner/env`. Install and sign in to [Claude](/help/claude) or [Codex](/help/codex) as that user. Use a separate unprivileged user when [isolating server secrets](/help/sicherheit).

Check [Agents](/agents) or [System](/system) for reachability and reported executors. On the runner, `journalctl --user -u werkbank-runner` shows service messages. To disable the runner, stop its service and revoke its token. Rebuild and reinstall an outdated runner while keeping its token.

## Platforms and terminals

The native Windows installer and native Windows agent runs are unverified. WSL needs systemd enabled for service installation. Terminal display modes are experimental and do not report costs. The optional web terminal needs the documented PTY dependency. See the repository's `docs/en/operations.md` for install commands.

Set `WERKBANK_PROJECTS_ROOT` to enable local-folder [import](/help/import). Worktree retention uses `WERKBANK_WORKTREE_DAYS`. On-runner project and post-run script setup lives in `~/.config/werkbank/hooks.json`.
