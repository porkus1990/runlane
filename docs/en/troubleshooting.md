# Troubleshooting

[Deutsch](../fehlerhilfe.md) · [Operations](operations.md)

| Symptom | Check | Action | Expected result |
|---|---|---|---|
| No agent CLI in Docker | System and Agents executor status | Sign in to the CLI under a separate runner's user and connect that runner | The runner reports the required executor |
| Git rejects access | Settings → Connections → Check, token scope and repository selection | Correct permissions or the linked connection | Check reports access to the intended repository |
| Model unavailable | Executor and model reported by the run, provider account restrictions | Choose an eligible model and executor | The next run uses the selected model |
| Runner offline | Runner service and its outbound server URL | Restart the service after correcting the URL or token | Agents shows Online and a fresh heartbeat |
| Budget exhausted | Automation and limits and reported usage | Wait for the next budget day or update the limit | A queued run can start when a runner is available |
| Approval expired | Approval status in the card or Approvals | Review and use the available continuation action | The continuation is visible in the card |
| PR checks missing | Refresh PR status and verify check read permissions with the provider | Grant needed read access and retry the status check | Available checks appear in review |
| Restore incomplete | Backup directory, vault key and file permissions | Stop the server, restore the right backup and use the matching key | Sign-in, saved projects and known connections work |

The System report can be reviewed and downloaded locally. Remove sensitive data before sharing it.
