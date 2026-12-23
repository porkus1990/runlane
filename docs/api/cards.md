# Karten, Kommentare und Spalten

Karten liegen in Spalten eines Projekts; Kommentare und Verlauf gehören zur Karte. Spalten bestimmen Rolle und Auslöser (`todo`, `doing`, `review`, `done`, Agent-Start).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/cards` | angemeldet (sichtbare Projekte) | Karten über alle sichtbaren Projekte, Filter und `cursor`/`limit`; `next_cursor` ist `null` nach der letzten Seite |
| `GET /api/projects/:id/cards` | Projektmitglied | Karten eines Projekts |
| `POST /api/projects/:id/cards` | Entwicklung, Leitung | Karte anlegen (201); Obergrenzen des Projekts gelten für Entwicklung |
| `GET /api/cards/:id` | Projektmitglied | Karte mit Kommentaren, Verlauf, Abhängigkeiten |
| `PATCH /api/cards/:id` | Entwicklung, Leitung | Karte ändern (nur genannte Felder) |
| `PATCH /api/cards/:id/agent-config` | Entwicklung, Leitung | Agent-Einstellungen der Karte zusammenführen; `null` entfernt eine Einstellung |
| `POST /api/cards/:id/move` | Entwicklung, Leitung | Karte in eine Spalte verschieben (`column_id`, `after_id`, `before_id`) |
| `GET /api/cards/:id/comments` | Projektmitglied | Kommentare |
| `POST /api/cards/:id/comments` | Entwicklung, Prüfung, Leitung | Kommentar anlegen (201, `body`) |
| `GET /api/cards/:id/events` | Projektmitglied | Verlauf der Karte |
| `GET /api/cards/:id/runs` | Projektmitglied | Läufe der Karte |
| `POST /api/cards/:id/runs` | Entwicklung, Leitung | Lauf starten (201) |
| `POST /api/cards/:id/criteria/suggest` | Entwicklung, Leitung | Akzeptanzkriterien vorschlagen lassen (201 `{ card_id, run_id }`; 409 `runs.criteria_pending`, `runs.no_backlog`) |
| `GET /api/projects/:id/columns` | Projektmitglied | Spalten eines Projekts |
| `POST /api/projects/:id/columns` | Leitung | Spalte anlegen (201) |
| `PATCH /api/columns/:id` | Leitung | Spalte ändern |
| `POST /api/columns/:id/move` | Leitung | Spalte verschieben |
| `DELETE /api/columns/:id` | Leitung | Spalte löschen (`move_to` nimmt die Karten mit; 204) |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). Weitere: `board.limit_exceeded` (403, `details.field`), `board.*` je Regel. Karten sind per Cursor seitenweise (Standard 50).

```
curl -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/json" \
  -d '{"title":"Login-Fehler beheben","column_id":"01JF0000000000000000000001"}' \
  https://run.example.org/api/v1/projects/01JF0000000000000000000002/cards
```

Siehe auch [Board](board.md).
