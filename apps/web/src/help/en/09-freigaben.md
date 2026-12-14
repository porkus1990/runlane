# Runs and approvals

Open a card to view, cancel, retry or revise a run. A question sends the card to Waiting for you until you respond. To pause new runs, use Automation and limits in [Settings](/settings). Existing runs can finish. Budget and concurrency limits can also leave runs queued.

The card's approval level takes precedence over the project's level. The default is `external`.

| Level | Behavior |
|---|---|
| `none` | Plugin tools run without a prompt |
| `external` | Tools with external effects require approval |
| `plan` | Approve a read-only plan first, then apply the external level |
| `every_step` | Each plugin tool call requires approval, with shell and web tools disabled |

Review and edit previews in [Approvals](/approvals). Approval may enable an external effect such as email, a calendar invitation or repository creation. Denying with a note sends feedback to the agent. Denying without a note stops the run. An approval expires after 24 hours and the run stays paused until you continue it.

Tool rules block recognized merges, force pushes, pushes to the default branch, repository deletion or transfer, and payment actions regardless of approval level. A disguised tool name may fall under the normal approval rules. Profiles only provide guidance. Plugin declarations refer to the plugin itself and do not sandbox its process. Use [Notifications](/help/benachrichtigungen) to receive approval alerts.
