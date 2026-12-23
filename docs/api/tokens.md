# API-Tokens

Nur der Besitzer in der Browser-Sitzung verwaltet Tokens; ein Token kann keine Tokens anlegen.

## `POST /api/api-tokens`

| Feld | Bedeutung |
|---|---|
| `name` | 1 bis 100 Zeichen |
| `scopes` | `runner`, `mcp`, `api:read`, `api:write` (mindestens einer) |
| `project_id` | Projektbindung; `null` = global |
| `expires_at` | ISO-Zeitstempel. Fehlt er, gilt der Standard (90 Tage, bei globalem Schreibrecht 30). Höchstens `RUNLANE_TOKEN_MAX_DAYS` Tage, bei globalem Schreibrecht höchstens 30 |
| `confirm_global_write` | `true` bestätigt Schreibrechte (`api:write`, `mcp`) ohne Projektbindung |

Antwort 201 mit `token` (ohne Hash, mit `expires_at`) und `secret` (nur einmal). Fehler (400): `runners.token_global_write`,
`runners.token_global_write_expiry`, `runners.token_expiry_too_long`, `runners.token_expiry_past`.

## Nutzung

`Authorization: Bearer <secret>`. Abgelaufene Tokens ergeben 401. Je Token gelten `RUNLANE_TOKEN_RATE_PER_MINUTE`
Anfragen pro Minute; darüber 429 mit `Retry-After` (Sekunden).

## `GET /api/api-tokens`, `DELETE /api/api-tokens/:id`

Liste (mit `expires_at`, `last_used_at`) und Widerruf. Beides steht im Audit-Log (`api_token.created`,
`api_token.deleted`) mit Projektbindung, Rechten und Ablauf, nie mit dem Token-Wert.
