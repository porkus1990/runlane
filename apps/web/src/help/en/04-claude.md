# Claude Code and Anthropic API

On the runner machine, install Claude Code and sign in as the same operating-system user that starts the runner:

```bash
claude auth login
claude auth status
```

Runlane invokes `claude` on the runner. Subscription tokens from claude.ai are not accepted as connection secrets. [Agents](/agents) shows runner reachability separately from the sign-in status reported for the embedded runner.

To use pay-as-you-go API billing, create an Anthropic API key connection in [Settings](/settings). The embedded runner can use the stored key. A remote runner uses its local sign-in or its own `ANTHROPIC_API_KEY` configuration. API runs, including Agent SDK runs, are unverified with the real provider.

Choose an executor, model, approval level and runner in the card's agent settings. `claude-code` is used for Code cards by default. The embedded `agent-sdk` can run Action and Research cards with an API key. Model rules in Settings choose the first matching rule. The provider controls access to the selected model. Other CLIs and cloud execution have separate setup and verification limits. See [Codex](/help/codex).

Code cards can change repository files and run commands. Action cards use approved tools and Research without a repository uses web tools. See [Approvals](/help/freigaben). A post-run reviewer adds a separate research run and may incur costs. Cost limits require usable cost data from the executor.

If a run fails, look at its log and [System](/system). An incomplete run may leave changes on its branch without opening a pull request. Project instructions from `CLAUDE.md` or `AGENTS.md` supplement the task. Repository hooks, user settings and `.mcp.json` are not loaded by Runlane.
