# Zeitplan-API (AP 4.1)

Anmeldung, Fehlerformat und `snake_case` wie in [board.md](board.md). Gespeichert wird der Zeitplan an der Karte
(`PATCH /api/cards/:id`, Feld `schedule`): `{ "at": "<ISO>" }`, `{ "cron", "tz", "until" }` oder `null`. Ungültig:
400 `schedule.invalid`.

| Methode und Pfad | Body | Antwort |
|---|---|---|
| `POST /api/schedule/preview` | `{ text, tz? }` (deutscher Satz) oder `{ schedule }`; speichert nichts | `{ schedule, description, next }` (`description`: Wortlaut eines Cron-Ausdrucks oder `null`; `next`: bis zu 3 Termine) |
| `GET /api/schedule` | | `{ catch_up, timezone }` |
| `PATCH /api/schedule` | `{ catch_up }`, nur Browser-Sitzung | wie `GET` |

Wiederkehrende Zeitpläne kennen zwei optionale Felder (fehlen sie, gelten die Standardwerte, bestehende Zeitpläne laufen
unverändert): `overlap` (`skip` Standard, `queue`, `allow`) und `max_open_children` (1 bis 20, Standard 3). Ist noch ein
Kind der Vorlage offen (Lauf eingereiht, laufend, wartet auf Antwort oder Freigabe), lässt `skip` den Termin aus; `queue`
erlaubt höchstens ein zusätzlich wartendes Kind; `allow` startet trotzdem. Die Obergrenze offener Kinder gilt für jede Regel.
Ein ausgelassener Termin erzeugt das Karten-Ereignis `schedule_skipped` `{ occurrence, reason, open }` (`reason`:
`child_open`, `child_waiting`, `max_open_children`) und den Audit-Eintrag `schedule.skipped`; die nächste Ausführung wird
normal berechnet. Einmaltermine sind nicht betroffen.

Nicht verstandener Satz: 400 `schedule.not_understood`.

Verlauf der Karte: `schedule_fired`, `schedule_missed`, `schedule_child` `{ occurrence, ref }`, `schedule_from`
`{ occurrence, ref }`.
