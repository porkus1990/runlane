# GitHub, Gitea and GitLab

In [Settings](/settings), add a connection and run Check. Runlane encrypts the token and shows only a masked value.

## GitHub

Create a fine-grained token and limit it to the repositories you will use. Grant Metadata read access and Contents and Pull requests read/write access. Grant Issues read/write for issue synchronization. Add Administration read/write only to create repositories. Cloud execution requires Actions read/write. Missing checks can also indicate missing Actions or Commit statuses read access.

The connection check uses the chosen test repository or a recently used private one. It checks access without creating a repository. It does not check the Actions permission. GitHub Apps are not supported for connections.

## Gitea, Forgejo and GitLab

Enter the server URL using HTTPS, except for localhost. Gitea and Forgejo use an access token with read permission for user and read/write access for repository and issue. GitLab uses an access token with the `api` scope. Real deployments of these providers are unverified. Issue synchronization and GitHub Actions execution require GitHub. GitLab template repositories are unsupported.

## Pull requests and branch protection

Runlane polls open pull requests every five minutes. Webhook setup currently uses the API (`POST /api/connections/:id/webhook`). Use branch protection on the default branch. The owner can explicitly merge eligible GitHub PRs in the card. See [Security](/help/sicherheit) for runner permissions. To stop using a connection, unlink it from projects and delete it in Settings. Revoke the token at the provider if it is no longer needed.

After the first pass, issue synchronization only asks for changes and runs a full pass daily. If GitHub reports its rate limit, it pauses until the reported time and then resumes by itself; very long lists are loaded in sections, and the "Issues" dialog shows the progress.
