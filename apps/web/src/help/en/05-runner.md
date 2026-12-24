# Runners

A runner executes the runs. The **built-in** one runs in the server. A **separate** runner connects to the server itself, the server does not need to reach your machine. It needs `git`, the agent CLI (for example `claude`, signed in) and Node 22.18 or later.

## Connecting a machine

1. In [Settings](/settings), section "Runners", download the package for the server version and, if needed, the setup of the Linux runner account.
2. Set up the separate service account on the target machine. On the same machine as the server, run `sudo bash runner-account.sh /path/to/server-data` with the actual data directory of the server. Add separate key, backup and private project folders. Install Git and the agent CLI for the runner account.
3. Copy the runner package to the target machine and start the installation in the terminal of the runner account (Linux or WSL with systemd):

```bash
node runlane-runner.mjs runner install --server https://runlane.example.org
systemctl --user status runlane-runner
```

Enter the device code from the terminal in the runner settings. Check device and project and confirm the pairing within five minutes. The installer stores the credential in the protected folder `~/.config/runlane-runner/credential` of the runner account. To pair again use `runner install --re-pair`. To disconnect use `runner unpair` or revoke the access in the runner settings.

For manual access the browser shows the token once. Use `runner install --manual-token` and paste it only into the hidden prompt in the terminal. Older installers ask for the token without this flag.

The service remembers `PATH` and `node` of the installation. After changing the Node version or adding tools, run `install` again. Options are `--max-parallel`, `--resource name=n`, `--label name` and `--data folder` (default `~/.runlane-runner`).

## Windows without WSL

`deploy/windows/install-runner.ps1` creates a task at sign-in. **Never run on Windows yet**, runs with `claude` are untested there too. Use WSL.

## Watching in the terminal

With `runner --display herdr` or `--display tmux`, Claude Code runs visibly in herdr or tmux. For the installed service and the built-in runner set the variable `RUNLANE_DISPLAY` (service: `~/.config/runlane-runner/env`). On the first visible run per repository Claude Code asks for trust: the run waits until you agree in the terminal. Visible runs report no costs.

### In the browser (web terminal)

With `web-terminal` instead of `herdr` the screen appears in the run view. "Take over" allows one line of text and the keys ↑, ↓, Enter and Esc; the run then stays open until you press "Hand back". Confirm the trust dialog there with ↓ and Enter. The runner needs the package `@lydell/node-pty` for this, for the installed program like this:

```bash
cd ~/.local/share/runlane-runner && npm install @lydell/node-pty@1.2.0-beta.18
```

Without the package the run has no terminal and says so in the log. Untested on Windows, macOS and in the Docker image.

## Lost connection

If the server loses the connection to a runner, it does not end that runner's runs at once: the card gets a note and the run waits. Only after `RUNLANE_RUNNER_GRACE_MIN` (30 minutes by default) is it treated as lost. If the same runner reports success later, it is accepted as long as there is no follow-up run.

## Outdated

If a runner is older than the server, the runner list says so. Download the matching version and repeat `install`.

## Local folders and new projects

With the runner inside the server, Runlane checks the folder when you save and warns if it is missing or holds no Git repository; you can still save it. A run that does not find the folder is not repeated automatically.

- `RUNLANE_PROJECTS_ROOT`: folder whose Git repositories the [import](/help/import) finds.
- `RUNLANE_WORKTREE_DAYS`: after this many days without a run a worktree is deleted, open changes stay as a commit in the branch (default 14, `0` = never).
- `~/.config/runlane/hooks.json`: where new projects are cloned to and what runs afterwards.

For Codex see [ChatGPT sign-in](/help/codex). Check in [Agents](/agents) or [System](/system) whether the runner is online and reports the wanted executor. To deactivate, stop the service and revoke the token in Settings.
