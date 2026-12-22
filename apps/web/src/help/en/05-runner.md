# Runners

The embedded runner runs in the server process. A separate runner opens its own outbound connection to the server. It needs Git, Node 22.18 or later, and a supported agent CLI accessible to its user.

## Connect a separate runner

1. In [Settings](/settings) → Runners, download the package for the server version and, if needed, the Linux runner account setup.
2. Configure the dedicated service account on the target machine. When it shares the server machine, run `sudo bash runner-account.sh /path/to/server-data` with the actual server data directory and any separate key, backup and private project directories. Install Git and the agent CLI for the runner account.
3. Copy the package to the target machine and run the installer as the runner account, on Linux or WSL with systemd enabled:

```bash
node werkbank-runner.mjs runner install --server https://werkbank.example.org
systemctl --user status werkbank-runner
```

In the runner settings, enter the device code shown in the terminal. Check the device and select its project, then confirm the pairing within five minutes. The installer stores the credential in `~/.config/werkbank-runner/credential` under the runner account. Use `runner install --re-pair` to pair again. Use `runner unpair` or revoke the credential in runner settings to disconnect.

With manual access, the browser shows the token once. Run `runner install --manual-token` and paste it at the hidden terminal prompt. Older installers prompt for the token without that flag.

The service captures the installer's PATH and Node location, so reinstall after changing them. Set service environment variables in `~/.config/werkbank-runner/env`. Sign in to [Claude](/help/claude) or [Codex](/help/codex) as the runner account. Check [Agents](/agents) or [System](/system) for reachability and reported executors. On the runner, `journalctl --user -u werkbank-runner` shows service messages.

## Platforms and terminals

The native Windows installer and native Windows agent runs are unverified. WSL needs systemd enabled for service installation. Terminal display modes are experimental and do not report costs. The optional web terminal needs the documented PTY dependency. See the repository's `docs/en/operations.md` for install commands.

Set `WERKBANK_PROJECTS_ROOT` to enable local-folder [import](/help/import). Worktree retention uses `WERKBANK_WORKTREE_DAYS`. On-runner project and post-run script setup lives in `~/.config/werkbank/hooks.json`.
