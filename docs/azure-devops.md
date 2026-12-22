# Azure DevOps in Runlane

## Deutsch

Unter **Einstellungen → Tickets, Wissen und Chat** eine Azure-DevOps-Verbindung mit Organisation, Azure-Projektname und Runlane-Zielprojekt anlegen. Für die Work-Item-Prüfung ein vorhandenes Work Item als Zugriffsprobe wählen. Für Code und Build die Repository-UUID eintragen. Im Zielprojekt braucht der Import eine Backlog-Spalte ohne automatischen Start.

| Verbindung | Kleinster PAT-Bereich | Aktion |
| --- | --- | --- |
| Work Items | Work Items (Lesen), `vso.work` | Zugriffsprobe, Work Item mit Titel und Status in eine Karte übernehmen |
| Repositories | Code (Lesen), `vso.code` | PR, Work-Item-Verknüpfung und Branchrichtlinien prüfen |
| Pipelines | Build (Lesen), `vso.build` | Einzelnen Build prüfen |
| Kommentare | Work Items (Lesen und Schreiben), `vso.work_write` | Ergebnis nach Vorschau und Bestätigung senden |

Vor dem Import die Vorschau ansehen. Das Work Item muss in Azure DevOps mit dem ausgewählten Pull Request verknüpft sein. Bei der Prüfung Kartenreferenz, Code- und Build-Verbindung, PR-ID und Build-ID wählen. Die Prüfung erwartet den Build des PR-Quellbranches und dessen identischen Quellcommit. Azure-Builds eines synthetischen Merge-Commits, Forks und abweichende Branchstände werden abgewiesen. Fehlende, mehrdeutige oder nicht genehmigte erforderliche Richtlinien blockieren das Speichern des Ergebnisses und den Versand. Die gespeicherte Prüfung enthält Repository-ID, Branch, PR, Commit und Build. Ein Ergebnis kann nur mit der separaten Kommentarverbindung gesendet werden. Einstellungen zur unabhängigen Freigabe werden angewendet.

Zum Sperren des Versands die Kommentarverbindung entfernen. Für die restlichen Teilfunktionen die jeweilige Verbindung entfernen. Karten, bestehende externe Referenzen und gespeicherte Prüfungen bleiben lesbar. Ein unklarer Versand bleibt in der Liste zur Klärung und wird nicht automatisch wiederholt.

## English

In **Settings → Tickets, knowledge and chat**, add an Azure DevOps connection and enter the organization, Azure project name and destination Runlane project. Enter an existing Work Item as the access check for Work Items, and the repository UUID for Code and Build. The destination project needs a backlog column without automatic start.

| Connection | Minimum PAT scope | Action |
| --- | --- | --- |
| Work Items | Work Items (Read), `vso.work` | Probe access and import the selected Work Item’s title and status |
| Repositories | Code (Read), `vso.code` | Verify a PR, its Work Item link and branch policies |
| Pipelines | Build (Read), `vso.build` | Verify one build |
| Comments | Work Items (Read & write), `vso.work_write` | Send a result after preview and confirmation |

Preview the Work Item before importing it. It must already be linked to the selected pull request in Azure DevOps. For verification, select the card reference, Code and Build connections, PR ID and build ID. The build must report the PR’s source branch and exact source commit. Verification rejects synthetic merge commits, forks and different branch versions. Missing, ambiguous or unapproved required policies block saving and delivery. Saved verification includes repository ID, branch, PR, commit and build. Use a separate Comments connection to send the result. Runlane applies the project’s independent approval setting.

Remove the Comments connection to disable delivery. Remove each remaining connection to disable its capability. Existing cards, external references and verification records remain readable. An uncertain delivery stays in the reconciliation list and requires manual confirmation.

## Adapter contract

- Fixed Azure DevOps Services host `dev.azure.com`. Local target selection uses an existing Runlane project and explicit Azure IDs. The adapter checks the Azure project name on Work Item reads and correlates the immutable project UUID across PR and build responses.
- `probe` tests the selected capability by reading an existing Work Item, repository metadata or up to one build. The comments probe checks visibility and cannot certify write permissions. `read` and `preview` select one Work Item, PR and build. `execute` posts a single explicit result comment. `reconcile` records a confirmed receipt or holds a disputed delivery for manual confirmation. `revoke` is separate connection deletion. `listTargets` and background sync are unavailable.
- The adapter uses REST 7.1 for work items, builds, pull requests, PR Work Item references and policy configuration. It uses 7.1-preview.1 for policy evaluations and 7.1-preview.4 for comments. Complete policy lists are required. If the provider indicates continuation, the check stops. The adapter rejects incomplete and mismatched responses, surfaces throttling to the caller, and retries no writes.
- Runlane stores a bounded verification record and the established delivery digests and receipts. Provider response documents and PATs do not enter cards or test evidence. PATs are stored in the credential vault. The workspace’s existing card, audit and settings retention applies.
- Mocked acceptance covers Work Item import, project mismatch, auth failure and throttling, PR linking, successful and failed builds, blocked or incomplete policy evaluation, stale confirmation, revoked comment rights and duplicate and uncertain delivery. Live verification belongs to V26 and requires a separately authorized test project and PATs.

Official contracts for V26 field and scope verification:

- [Microsoft Learn · Azure DevOps Work Items](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/get-work-item?view=azure-devops-rest-7.1)
- [Microsoft Learn · Azure DevOps Pull Requests](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-request?view=azure-devops-rest-7.1)
- [Microsoft Learn · Azure DevOps Builds](https://learn.microsoft.com/en-us/rest/api/azure/devops/build/builds/get?view=azure-devops-rest-7.1)
- [Microsoft Learn · Azure DevOps Policy Evaluations](https://learn.microsoft.com/en-us/rest/api/azure/devops/policy/evaluations/list?view=azure-devops-rest-7.1)
- [Microsoft Learn · Azure DevOps Comments](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/comments/add-work-item-comment?view=azure-devops-rest-7.1)
