# Codex CLI and ChatGPT

Install Codex CLI on the machine of the [runner](/help/runner). Sign in there as the same operating-system user that starts the runner:

```bash
codex login
codex login status
```

Choose the ChatGPT sign-in. A reachable runner and an active sign-in are two separate states. [Agents](/agents) shows the available executors, [Settings](/settings) → "Connections" the checked Codex sign-in status of the built-in runner. On a separate runner check the status on site.

On a Code card select `codex-cli` and a matching runner. The agent runs with the permissions of that user. The Docker server image contains no Codex CLI. [System](/system) shows notices about missing programs and unreachable runners.

## API billing

If you want to use the OpenAI API, save a key under "Connections". The option for API runs takes precedence over ChatGPT and can cost money. Without that option the stored key is used to check the connection. A subscription and API usage are billed separately. Runlane can only evaluate costs if the executor reports them.
