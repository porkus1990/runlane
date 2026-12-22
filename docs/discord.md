# Discord-Threads in Runlane

Unter **Einstellungen → Tickets, Wissen und Chat** legt ein Workspace-Inhaber einen Discord-Zugang für ein Runlane-Projekt, einen Discord-Server und einen Kanal an. Dafür braucht er das Bot-Token und die IDs aus Discord. Für einen privaten Thread muss der Bot bereits Mitglied sein. Der Bot sollte in Discord nur Zugriff auf die freigegebenen Kanäle haben.

1. Den gespeicherten Zugang auswählen und die Thread-ID eingeben. **Thread-Zugriff prüfen** zeigt Lese- und Antwortrechte getrennt. Die Prüfung ruft Konten- und Kanalmetadaten ab.
2. **Antworten einschalten** wählen. Kartenkürzel und Status, Rückfrage oder Ergebnis eingeben. Die Vorschau zeigt Server, Kanal, Thread, Nachricht und den Link zur Runlane-Karte. Der Link setzt eine Anmeldung mit Projektzugriff voraus.
3. Den Versand oder die zweite Freigabe bestätigen. Ein erfolgreicher Anbieterbeleg enthält Discord-Nachrichten-ID und Runlane-Kartenlink. Runlane speichert beides im Audit-Protokoll. Die Nachricht bleibt im ausgewählten Thread und erzeugt keine Erwähnungsbenachrichtigungen oder Linkvorschau.

Mit **Antworten ausschalten** bleibt der Zugang lesbar und die Versandfreigabe erlischt. Ein bereits an Discord übergebener HTTP-Aufruf kann dabei weiterlaufen. Bei unklarer Zustellung sperrt Runlane weitere Zustellungen für diese Karte und diesen Dienst. Ein Workspace-Inhaber kann eine beim Empfänger belegte Zustellung bestätigen. Ein fehlender Beleg gibt den Versand nicht frei. Beim Entfernen des Zugangs bleiben Audit-Einträge und unbestätigte Zustellungen erhalten. Discord-seitige Änderungen gehören zu V31.

## Adaptervertrag

| Fähigkeit | Umfang |
| --- | --- |
| `probe` | Metadaten zum Bot, seinen Rollen, dem gebundenen Kanal und einem ausgewählten Thread lesen. |
| `listTargets` | Der gespeicherte Server und Kanal sowie die eingegebene Thread-ID sind die Auswahl. Es gibt keine automatische Suche. |
| `read` | `VIEW_CHANNEL` und `READ_MESSAGE_HISTORY` nach Rollen und Kanal-Overwrites prüfen. Der Adapter liest keinen Nachrichtenverlauf. |
| `preview` | Ziel, Projekt, Karte, Inhalt, Verbindungsversion und Bot an die Freigabe binden. |
| `execute` | `SEND_MESSAGES_IN_THREADS` zusätzlich prüfen. Archivierte und gesperrte Threads vor dem Versand ablehnen. Nur in den bestätigten Thread schreiben. |
| `reconcile` | Bestätigte Anbieter-ID protokollieren. Bei unklarem Ausgang die Sperre halten und nur einen belegten Vollzug manuell bestätigen. |
| `revoke` | Antworten je gespeicherter Projekt-/Server-/Kanalbindung in Runlane sperren oder den Zugang entfernen. |

Der Adapter verwendet Discord REST v10 mit `Bot`-Authentifizierung und festem API-Ursprung. Zur Prüfung der Rechte verwendet er `GET /users/@me`, `GET /guilds/{guild.id}/members/{user.id}`, `GET /guilds/{guild.id}/roles`, `GET /channels/{channel.id}` und bei privaten Threads `GET /channels/{channel.id}/thread-members/{user.id}`. Für die Zustellung verwendet er `POST /channels/{channel.id}/messages` mit der Thread-ID als Kanal-ID. Er verweigert Bots mit `ADMINISTRATOR`, unterdrückt Erwähnungen über `allowed_mentions` und setzt einen begrenzten Discord-Nonce als zusätzliche Duplikatsperre. Der dauerhafte Duplikatschutz und der Sperrzustand liegen in Runlane.

Es gibt keine automatische Wiederholung bei 429, Zeitüberschreitung oder unklarem Anbieterstatus. Die API gibt die Wartezeit von Discord in Sekunden als `retryAfter` weiter, sofern der Antwortheader eine lesbare Angabe enthält. Die Rechte- und Archivprüfung erfolgt direkt vor der Versandreservierung. Discord bietet für diesen Aufruf keine bedingte Schreiboperation, daher kann der Administratorzustand zwischen Prüfung und Schreiben wechseln. Runlane speichert Zielkennungen und Belege nach den vorhandenen Verbindungs-, Versand- und Auditregeln. Kontoabhängige Limits, die aktuelle Discord-Dokumentation und die zulässige Aufbewahrung der Kennungen benötigen die externe Prüfung V31.

- [Discord API Reference](https://docs.discord.com/developers/reference)
- [Discord Permissions](https://docs.discord.com/developers/topics/permissions)
- [Discord Channel Resource](https://docs.discord.com/developers/resources/channel)
- [Discord Message Resource](https://docs.discord.com/developers/resources/message)
- [Discord Rate Limits](https://docs.discord.com/developers/topics/rate-limits)
