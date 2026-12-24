# Runs and approvals

## Runs

The card shows its runs with events, costs and result. You can cancel, restart (new session) or rework (continues the session with your feedback). If the agent asks back, the card waits in "Wartet auf dich" until you answer.

Limits in [Settings](/settings) → "Automation and limits": emergency stop, daily budget, parallel runs and runs per card and day (default 3). With a pause or a used-up budget, runs stay in the queue.

Each project also has its own limit of concurrent runs (default 1, board → "Settings", 1 to 10). A waiting card names the reason, for example "Waiting for DEMO-3 (project limit 1)".

## Limits per project

On the board under "Settings" the owner and the project lead set the daily budget and the cost, turn and token limit per run. The server stops a running run that exceeds a limit. "Upper limits" says what developers may set on a card at most. There you can also enable the four-eyes rule: whoever started a run then does not confirm its approvals and merge, provided there is a second eligible person.

A run that waits longer than 14 days for an answer or approval ends (`RUNLANE_PARKED_DAYS`).

## Approval levels

The level is set on the card, otherwise on the project, otherwise "external" applies.

| Level | What happens |
|---|---|
| `none` | plugin tools run without asking |
| `external` | tools with effects outside (for example sending mail) need your approval |
| `plan` | first a plan without write access, after approval continue like `external` |
| `every_step` | every plugin call needs an approval, no shell and no web tools |

## Approving

Open approvals are in [Approvals](/approvals) with a preview (mail, event, diff, plan). You can approve, change the content or deny. Denying **without** a note ends the run, with a note the agent gets it back. A plan of an action or research denied this way puts the card into "Wartet auf dich", otherwise into "blocked" if the board has such a column. An approval expires after 24 hours; the run stays paused until you continue it.

The agent does not wait meanwhile: it ends its turn and your decision starts a follow-up run in the same session.

## Always blocked

Regardless of the level: merge, force push or push to the default branch, deleting or reconfiguring a repository, and payments. This is recognized by tool name and input; a misleadingly named tool only falls under the normal approval.

For notices about new approvals you can enable [notifications](/help/benachrichtigungen). An agent profile gives guidance on how to work. Approval levels control tool calls and do not change the operating-system permissions of a plugin.
