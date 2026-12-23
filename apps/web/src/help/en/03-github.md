# GitHub, Gitea and GitLab

You create connections in [Settings](/settings) → "Connections". The token is stored encrypted and only shown masked afterwards. "Check" names missing permissions.

## GitHub: fine-grained token

On github.com under **Settings → Developer settings → Personal access tokens → Fine-grained tokens** create a token. Under "Repository access" select the repositories Runlane should work with. Under "Repository permissions":

| Permission | Level | What for |
|---|---|---|
| Metadata | Read-only | always needed |
| Contents | Read and write | fetch and push branches |
| Pull requests | Read and write | open pull requests |
| Issues | Read and write | sync issues |
| Administration | Read and write | **only** if Runlane should create new repositories (tick "May create new repositories") |
| Actions | Read and write | **only** for execution in the cloud (GitHub Actions) |

The connection check tests Metadata, Contents, Pull requests, Issues and, if ticked, Administration, but **not** Actions. It checks one repository (the test repository entered, otherwise the most recently used private one) and creates nothing.

If Runlane does not show the CI status of a pull request, the token may additionally lack "Actions: Read-only" or "Commit statuses: Read-only". The flow has not been tried with a real token yet.

For existing repositories with normal Code runs you can connect a GitHub App instead of a token (Settings → "GitHub App and webhooks"). Checked with test data only so far.

## Gitea / Forgejo

Enter the "server address" (https, http only for localhost) and create a token under **Settings → Applications**: read "user", read and write "repository" and "issue".

## GitLab

Enter the server address and create an access token with the "api" scope.

Gitea and GitLab have not been checked against real servers yet. Issue sync through the board and cloud execution exist only for GitHub, and GitLab cannot create anything from template repositories.

## Pull requests and webhooks

Without a webhook, Runlane polls open pull requests every 5 minutes; this is enough for use at home. Webhooks can so far only be set up through the API (`POST /api/connections/:id/webhook`).

## Branch protection

Enable protection for the default branch at the provider. Runlane does not push agent branches there. A merge by the owner remains an explicit action in the card. Code agents run without a Runlane sandbox ([Security](/help/sicherheit)).

To deactivate, remove the project links and delete the connection in Settings. Revoke a token you no longer need at the provider.

After the first pass, issue sync only asks for changes and runs a full pass daily. If GitHub reports its limit, it pauses until the reported time and then resumes by itself; very long lists are loaded in sections and the "Issues" dialog shows the progress.
