# Benachrichtigungen

Kanäle: Web-Push, ntfy, E-Mail. Zugangsdaten werden nie zurückgegeben.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/notifications` | angemeldeter Browser | Einstellungen und eigene Geräte |
| `PUT /api/notifications` | angemeldeter Browser | Einstellungen ändern (`ntfy_token`/`email_password`: `""` löscht, fehlend behält) |
| `POST /api/notifications/test` | angemeldeter Browser | Testnachricht über die eingestellten Kanäle |
| `POST /api/notifications/push/key` | angemeldeter Browser | Öffentlicher Schlüssel für Web-Push |
| `POST /api/notifications/push` | angemeldeter Browser | Gerät anmelden (`subscription`, `label`) |
| `DELETE /api/notifications/push/:id` | angemeldeter Browser | Gerät abmelden (204) |
| `GET /api/notifications/deliveries` | Besitzer (Sitzung) | Zustellprotokoll: Zahlen der letzten 24 Stunden und letzte Probleme (nur feste Codes, keine Inhalte) |
| `POST /api/notifications/deliveries/:id/retry` | Besitzer (Sitzung) | Fehlgeschlagene oder tote Zustellung erneut versuchen |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). `notifications.invalid_url`, `notifications.no_topic`, `notifications.too_many_devices` (400).
