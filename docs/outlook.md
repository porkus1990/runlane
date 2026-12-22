# Outlook Mail und Kalender / Outlook Mail and Calendar

## Deutsch

Im angemeldeten Runlane unter **Einstellungen → Microsoft Graph** eine separate Outlook-Verbindung pro Dienst anlegen. Microsoft Graph ist standardmäßig deaktiviert. `WERKBANK_GRAPH_ENABLED=1` aktiviert die Einstellung. Für die Bedienung sind eine Runlane-Eigentümersitzung und die delegierte Zustimmung des gebundenen Microsoft-Kontos erforderlich. Die Schreibrechte separat für den jeweiligen Dienst erteilen.

| Dienst | Lesen und Vorschau | Ausführung |
| --- | --- | --- |
| Outlook Mail | `Mail.Read` für Posteingang und einzelne E-Mail | `Mail.ReadWrite` für Outlook-Entwürfe. Der Versand erfordert zusätzlich `Mail.Send`. |
| Outlook-Kalender | `Calendars.Read` für Standardkalender, Zeitraum, Verfügbarkeit und Einzeltermin | `Calendars.ReadWrite` für Erstellen, Verschieben oder Absagen. |

- Nach der Freigabe des Versands den Posteingang derselben Verbindung erneut laden. Unter **Gespeicherten Entwurf prüfen** den Entwurf anhand der Erstellzeit wählen. Runlane ruft den aktuellen Inhalt aus Outlook ab und vergleicht ihn mit der ursprünglichen Bestätigung.
- Posteingang laden, Nachricht und Projekt auswählen und die Übernahme bestätigen. Die Karte enthält Betreff und Quellenbezug. Der Link bindet Outlook-Nachrichten-ID, Konversation, Projekt, Verbindung, Version und Karte. Es werden weder Anhänge importiert noch Läufe gestartet.
- Empfänger, Betreff und Nur-Text-Inhalt vor dem Erstellen des Outlook-Entwurfs prüfen. Anschließend den Versand gesondert bestätigen. Runlane sendet genau die geprüften Felder als eigene Nachricht. Der gespeicherte Outlook-Entwurf bleibt als Kopie bestehen. Microsofts `202 Accepted` quittiert die Annahme der Anfrage. Der Empfang muss separat im Testpostfach geprüft werden.
- Anfang und Ende in UTC eingeben. Die Vorschau zeigt Konflikte im eigenen Standardkalender und die Teilnehmerliste. Verschieben und Absagen benötigen jeweils eine Bestätigung. Nur selbst organisierte, zeitgebundene Einzeltermine mit ETag werden bearbeitet. Serien, Vorkommen und Ausnahmen sind gesperrt.
- Eine neue Vorschau ausstellen, wenn Empfänger, Inhalt oder Ziel sich geändert haben. Die Bestätigung gilt einmalig und fünf Minuten lang für die zuständige Sitzung. Bei unklarer Anbieterwirkung sperrt Runlane weitere Schreibzugriffe für das betroffene Postfach und den Dienst, auch nach einem Neustart. Die Sperre wird nicht automatisch aufgehoben.
- Für den Rückweg die jeweilige Graph-Verbindung widerrufen oder Graph deaktivieren. Vorhandene Karten und gespeicherte Quellenbezüge bleiben lesbar. Keine automatische Löschung bei Microsoft.

## English

After granting permission to send, reload the inbox for the same connection. Under **Review saved draft**, select a creation time. Runlane reads the actual draft from Outlook and compares it with the original approval.

In the signed-in Runlane app, open **Settings → Microsoft Graph** and set up a separate Outlook connection for each service. Microsoft Graph is disabled by default. `WERKBANK_GRAPH_ENABLED=1` enables the setting. Use a Runlane owner session and delegated consent from the bound Microsoft account. Grant write access separately for each service.

| Service | Reading and preview | Execution |
| --- | --- | --- |
| Outlook Mail | `Mail.Read` for the inbox and individual messages | `Mail.ReadWrite` for Outlook drafts. Sending also requires `Mail.Send`. |
| Outlook Calendar | `Calendars.Read` for the default calendar, availability, and single events | `Calendars.ReadWrite` for creating, moving, and cancelling. |

- Load the inbox, select a message and project, and confirm the import. The card stores the subject and source reference. The link binds the Outlook message ID, conversation, project, connection, version, and card. Imports exclude attachments and do not start runs.
- Review the recipient, subject, and plain-text message before creating the Outlook draft. Confirm sending separately. Runlane sends precisely the reviewed fields as a separate message and the Outlook draft remains as a copy. Microsoft’s `202 Accepted` acknowledges the request. Verify receipt in the test mailbox separately.
- Enter start and end times in UTC. The preview shows conflicts in your default calendar and lists attendees. Moving and cancelling each require confirmation. Only timed, single events you organize with an ETag are eligible. Series, occurrences, and exceptions are blocked.
- Request a new preview after changing the recipient, content, or target. Each confirmation can be used once by its session and expires after five minutes. An unknown provider outcome blocks further writes for the affected mailbox and service, including after a restart. The lock remains until the outcome can be established.
- Revoke the relevant Graph connection or disable Graph to roll back. Existing cards and source references remain readable. Runlane does not automatically delete data in Microsoft.

## Microsoft Graph v1.0

The adapter uses `/me/mailFolders/inbox/messages`, `/me/messages`, `/me/sendMail`, `/me/calendarView`, and `/me/events`. Inbox and calendar reads show the first 25 and 50 results respectively, and calendar write previews require a complete conflict window. The adapter exposes no automatic sync or provider reconciliation. Access revocation delegates to the Graph connection settings. Outlook service limits include mailbox-level throttling. Requests to this adapter are limited to 30 per minute, and a provider `429` is surfaced with its numeric retry hint when available. Runlane makes no automatic write retries. [Microsoft Graph limits](https://learn.microsoft.com/en-us/graph/throttling-limits#outlook-service-limits)

Source metadata, audit entries, and outcome locks remain in the local Runlane database. Message excerpts stay within the preview, and Runlane stores neither draft plaintext nor attachments. The card subject is retained as card content. Outlook data retained by the provider follows the tenant’s own policy. [List messages](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) · [Create message](https://learn.microsoft.com/en-us/graph/api/user-post-messages?view=graph-rest-1.0) · [Send mail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0)

The calendar uses Graph `transactionId` on creation and conditional requests against the reviewed ETag for move and cancellation. The selected tenant’s behavior, including stale-condition handling and invitations, requires verification in V20 before production use. Organizer deletion is the Graph cancellation mechanism used here. [List calendar view](https://learn.microsoft.com/en-us/graph/api/user-list-calendarview?view=graph-rest-1.0) · [Create event](https://learn.microsoft.com/en-us/graph/api/user-post-events?view=graph-rest-1.0) · [Update event](https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0) · [Delete event](https://learn.microsoft.com/en-us/graph/api/event-delete?view=graph-rest-1.0)
