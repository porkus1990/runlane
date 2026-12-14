# Zeitplan-API (AP 4.1)

Anmeldung, Fehlerformat und `snake_case` wie in [board.md](board.md). Gespeichert wird der Zeitplan an der Karte
(`PATCH /api/cards/:id`, Feld `schedule`): `{ "at": "<ISO>" }`, `{ "cron", "tz", "until" }` oder `null`. Ungültig:
400 `schedule.invalid`.

| Methode und Pfad | Body | Antwort |
|---|---|---|
| `POST /api/schedule/preview` | `{ text, tz? }` (deutscher Satz) oder `{ schedule }`; speichert nichts | `{ schedule, description, next }` (`description`: Wortlaut eines Cron-Ausdrucks oder `null`; `next`: bis zu 3 Termine) |
| `GET /api/schedule` | | `{ catch_up, timezone }` |
| `PATCH /api/schedule` | `{ catch_up }`, nur Browser-Sitzung | wie `GET` |

Nicht verstandener Satz: 400 `schedule.not_understood`.

Verlauf der Karte: `schedule_fired`, `schedule_missed`, `schedule_child` `{ occurrence, ref }`, `schedule_from`
`{ occurrence, ref }`.
