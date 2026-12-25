# Benachrichtigungen

Kanäle: Web-Push, ntfy, E-Mail. Zugangsdaten werden nie zurückgegeben.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/me/notifications` | angemeldeter Browser | Eigene Auswahl und eigene Geräte: `{ scope, events, push: { devices } }` |
| `PUT /api/me/notifications` | angemeldeter Browser | `scope` (`mine`, `all`, `off`) und `events` (`waiting`, `done`, `failed`) |
| `POST /api/me/notifications/push/key` | angemeldeter Browser | Öffentlicher Schlüssel für Web-Push |
| `POST /api/me/notifications/push` | angemeldeter Browser | Eigenes Gerät anmelden (`subscription`, `label`); nur öffentliche `https`-Adressen |
| `DELETE /api/me/notifications/push/:id` | angemeldeter Browser | Eigenes Gerät abmelden |
| `GET /api/notifications` | Besitzer (Sitzung) | Einstellungen der Instanz und eigene Geräte |
| `PUT /api/notifications` | Besitzer (Sitzung) | Einstellungen ändern (`ntfy_token`/`email_password`: `""` löscht, fehlend behält; `language` `de`\|`en` für alle Nachrichten, fehlend behält, Vorgabe `de`) |
| `POST /api/notifications/test` | Besitzer (Sitzung) | Testnachricht über ntfy, E-Mail und die eigenen Geräte |
| `POST /api/notifications/push/key`, `POST /api/notifications/push`, `DELETE /api/notifications/push/:id` | Besitzer (Sitzung) | Frühere Adressen der eigenen Geräte, weiter gültig |
| `GET /api/notifications/deliveries` | Besitzer (Sitzung) | Zustellprotokoll: Zahlen der letzten 24 Stunden und letzte Probleme (nur feste Codes, keine Inhalte) |
| `POST /api/notifications/deliveries/:id/retry` | Besitzer (Sitzung) | Fehlgeschlagene oder tote Zustellung erneut versuchen |

## Empfänger von Push

Ohne gespeicherte Auswahl gilt für den Besitzer `all`, für Mitglieder `mine`; die Ereignisse folgen dann denen der
Instanz. `mine` heißt: zuständig für die Karte (`assignee` = `user:<id>`), ersatzweise wer den Lauf gestartet hat.
Betriebsmeldungen gehen nur an Besitzer. Zugriff auf das Projekt, Kontozustand und Auswahl werden beim Einreihen und vor
jedem Versuch geprüft; eine Nachricht, die nicht mehr zugestellt werden darf, wird verworfen.

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). `notifications.invalid_url`, `notifications.no_topic`, `notifications.too_many_devices` (400).
