# Security

Content from emails, web pages, issues or repositories may contain instructions that an agent could follow. Review it before starting a run. [Approvals](/approvals) and [plugin declarations](/help/plugins) serve different purposes. Profiles add instructions and do not restrict access.

Runlane encrypts credentials and delegates Git pushes and pull request creation to the runner. Code runs and repository commands can act with the runner user's permissions. An agent on the same host and user account as the server can reach the database and vault key. Run the server and agent under separate users without sudo or Docker access, or on separate machines with no shared secrets or Docker socket. Disable the embedded runner with `WERKBANK_EMBEDDED_RUNNER=0` when you separate them.

Runner credentials and configured provider keys remain available to their respective processes. Limit scopes, protect the default branch and use HTTPS. Use [Settings](/settings) to revoke stale runner tokens and remove unneeded connections and plugins. [System](/system) provides a local diagnostic report you can review before downloading. Share only information you have checked.

The repository's `docs/sicherheit.md` documents the threat model and unverified cases.
