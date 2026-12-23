# Audit-Log

Nur für den angemeldeten Besitzer (Sitzung); API-Tokens und Mitglieder erhalten 403.

## `GET /api/audit-log`

Neueste Einträge zuerst, seitenweise.

| Parameter | Bedeutung |
|---|---|
| `limit` | 1 bis 200, Standard 50 |
| `cursor` | `next_cursor` der vorigen Seite (undurchsichtig) |
| `actor` | exakter Akteur, z. B. `user:<id>`, `token:<id>`, `system` |
| `action` | Präfix der Aktion, z. B. `token.` |
| `from` / `to` | ISO-Zeit (`2026-01-01T00:00:00Z`); `from` inklusive, `to` exklusive |

Antwort: `{ "entries": [{ id, created_at, actor, action, target, details }], "next_cursor": string | null }`. `details` ist wie im Export geschwärzt. Ungültige Parameter ergeben 400.

## `GET /api/audit-log/export`

Vollständiger, aufsteigender Export mit `after=<ID>` und `limit` bis 1000; Antwort `{ entries, next }`.

## Ereignis `token.used`

Erste Nutzung eines API-Tokens je Stunde (und Prozess): `actor` und `target` sind die Token-ID, `details` enthält `project_id`, `method` und `route` (Muster ohne Query). Nie der Token-Wert.
