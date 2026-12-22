# Gmail in Runlane

## Deutsch

Aktiviere Gmail unter **Einstellungen → Plugins** und verbinde das vorgesehene Google-Konto. Die Aufgabe muss das jeweilige Werkzeug freigeben. Die erteilten Google-Rechte bestimmen, welche davon der Lauf erhält.

| Werkzeug | Erforderliches Recht | Wirkung |
| --- | --- | --- |
| `gmail.search` | `gmail.readonly` | Sucht Nachrichten und zeigt Metadaten und Textanfang. |
| `gmail.create_draft` | `gmail.compose` | Speichert einen Entwurf und liefert seine Kennung. |
| `gmail.send` | `gmail.send` | Sendet die freigegebene Nachricht. |

Prüfe unter **Freigaben** Empfänger, Kopien, Betreff, Inhalt und gegebenenfalls Thread und Entwurfskennung. Beim Versand eines Entwurfs übermittelt Runlane seine Kennung zusammen mit dem freigegebenen Inhalt. Eine neue Nachricht kann mit denselben Freigaberegeln direkt gesendet werden. Beim Antworten in einem Thread muss der Betreff zum Thread passen. `thread_id`, `in_reply_to` und `references` gehören zusammen.

Bei unbestätigtem Versand erscheint die Aufgabe nach Laufende im **Posteingang**. Die Eigentümerin oder der Eigentümer prüft den Vorgang in Gmail und bestätigt einen belegten Versand mit Begründung. Bis dahin bleiben weitere Gmail-Sendungen für diese Aufgabe gesperrt. Zum Pausieren neuer Gmail-Aktionen lässt sich das Plugin deaktivieren. Die Google-Verbindung bleibt für Kalender verfügbar.

## English

Enable Gmail in **Settings → Plugins** and connect the intended Google account. The task must release each tool. The Google permissions granted to the account determine which released tools the run receives.

| Tool | Required scope | Effect |
| --- | --- | --- |
| `gmail.search` | `gmail.readonly` | Searches messages and returns metadata and snippets. |
| `gmail.create_draft` | `gmail.compose` | Saves a draft and returns its ID. |
| `gmail.send` | `gmail.send` | Sends the approved message. |

Open **Approvals** to review recipients, copies, subject, body, and any thread or draft ID. When sending a draft, Runlane passes the ID with the approved content. You can also send a new message directly with the same approval requirement. To reply in a thread, use a matching subject. Include `thread_id`, `in_reply_to`, and `references` together.

After a run ends with an unconfirmed Gmail delivery, the task appears in the **Inbox**. The owner checks Gmail and confirms delivery with an explanation once they have evidence. Further Gmail sends for the task stay blocked until then. Disable the Gmail plugin to pause new Gmail actions. Calendar retains its Google connection.

## Local provider contract

The Gmail v1 contract tests use synthetic addresses and responses. They cover draft creation, draft sending with exact reviewed content, an empty receipt, invalid input, token renewal, and denied access. Live provider validation is tracked in V10.

- [Gmail draft creation](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create)
- [Gmail draft sending](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/send)
- [Gmail thread requirements](https://developers.google.com/workspace/gmail/api/guides/threads)
