# Codex CLI and ChatGPT

Install Codex CLI on the [runner](/help/runner) machine. As the operating-system user that starts the runner, run:

```bash
codex login
codex login status
```

Choose ChatGPT sign-in. Runner reachability and provider sign-in are separate. [Agents](/agents) shows available executors, and Connections in [Settings](/settings) shows Codex sign-in status for the embedded runner. Check sign-in locally on a separate runner.

On a Code card select `codex-cli` and a compatible runner. The agent runs with that user's permissions. The Docker server image does not include Codex CLI. [System](/system) reports missing programs and unreachable runners.

## API billing

For OpenAI API billing, save a key in Connections and enable its use for API runs. This overrides ChatGPT sign-in and may incur charges. A saved key without that option is used for connection checks. ChatGPT subscriptions and API usage are billed separately. Runlane can track costs only when the executor reports them.
