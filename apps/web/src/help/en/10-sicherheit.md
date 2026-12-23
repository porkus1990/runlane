# Security

Assume that an agent can be taken over by texts from mails, issues or web pages. The full description is in `docs/sicherheit.md` (German), an overview in `docs/en/security.md`.

## What is protected

- Secrets are stored encrypted in the vault, only shown masked and redacted in logs.
- The agent gets **no** token for pushing; the runner pushes and opens pull requests. Push attempts are blocked as well.
- Plugins run in the server. The agent does not see their secrets, only the released tools.
- Action and Research cards and runs with plugin secrets (Gmail too) run without a shell. The runner then runs no tests either.
- Only your browser session opens the web terminal; `!`, `/`, `#` and `&` at the start of a line trigger nothing there.
- Approving only works in your browser session, not with an API token. Approval levels, repositories and commands of a project can also only be changed when signed in.
- Texts from GitHub issues and from the repository analysis are marked as foreign text in the task. This is a hint to the agent, not a barrier.
- `gemini-cli` runs without sandbox and without asking and therefore only starts if the runner runs with `RUNLANE_GEMINI_YOLO=1`.

## What is not protected

**Runlane has no sandbox.** If an agent with a shell (Code and New project cards) runs as the same user on the same machine as the server, it can read and change `master.key` and the database, so decrypt all secrets and grant itself approvals. `setup_command`, `test_command` and CI also execute code from the repository.

To really protect secrets, separate server and agents:

- another user without `sudo` and without the `docker` group, server with `RUNLANE_EMBEDDED_RUNNER=0`, or
- server and runner in separate containers without a shared volume and without the Docker socket, or
- server on a VPS, Code runs on your PC.

The built-in runner is off by default. The steps for a separate user are in `docs/en/operations.md`, section "Separate runner".

Even when separated, the agent can reach what the runner itself needs: Claude sign-in, runner token and the Git tokens and API keys of the runs. Limit Git tokens to the needed repositories.

## Access and sessions

- **API tokens** expire: after 90 days by default, at most after 365 (`RUNLANE_TOKEN_MAX_DAYS`). Without a project binding they may only read unless the owner explicitly confirms write access. The diagnostics report older tokens without an end date.
- **Reach of keys:** on a connection, "Reach for runs" sets whether the key goes to runs of all runners, of selected projects only or of none. Choose "All runners" only if every runner is trustworthy.
- **Sessions:** [Settings](/settings) → "Account" lists your signed-in devices and ends all others. Without activity a session ends after 8 hours (`RUNLANE_SESSION_IDLE_MINUTES`).

## Also

- Enable branch protection at the Git provider.
- Without `https`, passwords, tokens and secrets travel unencrypted.
- Plugins are programs with your permissions; the declared permissions are not enforced technically.
- Behind a reverse proxy set `RUNLANE_TRUST_PROXY` (already entered in `docker-compose.vps.yml`), otherwise the login limit is shared by everyone.
- The security model and its limits are in `docs/sicherheit.md`.

In [System](/system) you can check a diagnostic report before downloading it locally. In [Settings](/settings) you can revoke tokens you no longer need or remove connections and plugins.
