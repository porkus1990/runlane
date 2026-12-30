# Claude and other agents

## Claude Code with your subscription

Install Claude Code on the machine of the runner and sign in:

```bash
claude auth login
claude auth status
```

Runlane starts the unchanged `claude` there and **stores no claude.ai credentials**. Subscription tokens are rejected as a connection.

## API key

In [Settings](/settings) → "Connections" create the type "Anthropic (API key)". The key from the Claude Console only goes to runs of the **built-in** runner. A separate runner uses its own sign-in or the `ANTHROPIC_API_KEY` variable of its environment (for the service in `~/.config/runlane-runner/env`). With an API key you pay by usage.

Runs with an API key, including `agent-sdk`, have not been checked against the real interface yet.

## Who runs a card?

Under "Agent settings" of the card you find executor, model, approval level, tools, runner, maximum runtime (default 60 minutes) and cost limit (default 5 USD).

| Executor | What for |
|---|---|
| `claude-code` | default for Code cards and wherever nothing else is possible |
| `agent-sdk` | default for actions and research without a repository once an API key is stored; built-in runner only |
| `gemini-cli`, `codex-cli`, `opencode` | other CLIs through templates; not checked against the real providers yet. `gemini-cli` only with `RUNLANE_GEMINI_YOLO=1` on the runner (no sandbox) |
| `cloud-github` | run in GitHub Actions, see `docs/cloud.md` (German); never run against GitHub yet |

With the model "auto", a rule table in [Settings](/settings) chooses by card type, label and text length.

Without cost data (Gemini, Codex, visible runs in the terminal) cost and daily budgets do not apply.

## Cards without code

"Action" cards get no file or shell tools, "Research" without a repository only web search. They need no repository. Except with level `none` the agent first presents a plan for [approval](/help/freigaben).

Action is only for effects outside (mail, event), Research only for pure research. Everything that needs files, tests or commands is a Code card.

## When is a card done?

At the end the agent reports explicitly whether it completed the task. After an approval the approved plan counts: once all its steps are carried out the run is successful, even if something is left for you, such as manual tests in follow-up cards. If the task is not complete, the run shows a yellow "Not completed" with "Still missing" below it, a comment names it as well and the card moves to "blocked" or "Wartet auf dich". If it already changed code, there is a pull request all the same; it says at the top what is missing. An action or research without this report waits for your review instead of moving to "Erledigt".

## Automatic rework, review, criteria

If the test command fails after a run, the agent reworks the result itself: 0 to 5 rounds in the project settings, 2 by default. Each round is a run of its own, costs money or quota, and stops when the budget of the card, the project or the day is not enough. The card then shows that the tests are red. A red CI of the pull request only starts a rework if you switch that on in the project settings.

If the automatic review is selected for a card, the reviewing agent (Claude Code) reads the code of the run, the diff and the test output without changing anything. Its findings appear as a comment on the reviewed card. Optionally (project setting) serious findings start one rework.

The agent also answers every acceptance criterion with met, not met or unclear; nothing is ticked off automatically. You can ask for criteria to be suggested: use “Suggest criteria” in the card. The suggestion appears as a comment and in the card; it is only applied when you choose “Take over suggestion”.

## Project rules

`CLAUDE.md` (otherwise `AGENTS.md`) from the top level of the repository is passed along. User settings, hooks and `.mcp.json` of the repository are **not** loaded.

Sign in as the same operating-system user that starts the runner. Check the executor in [Agents](/agents) and the diagnostics in [System](/system). For OpenAI and the ChatGPT sign-in there is a separate [Codex guide](/help/codex).
