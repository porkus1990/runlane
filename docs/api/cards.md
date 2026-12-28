# Karten, Kommentare und Spalten

Karten liegen in Spalten eines Projekts; Kommentare und Verlauf gehören zur Karte. Spalten bestimmen Rolle und Auslöser (`todo`, `doing`, `review`, `done`, Agent-Start).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/cards` | angemeldet (sichtbare Projekte) | Karten über alle sichtbaren Projekte, Filter und `cursor`/`limit`; `next_cursor` ist `null` nach der letzten Seite |
| `GET /api/projects/:id/cards` | Projektmitglied | Karten eines Projekts; `archived=true` zeigt das Archiv. Mit `limit` oder `cursor` seitenweise (`next_cursor`), das Archiv dann zuletzt Geändertes zuerst; ohne beide alle auf einmal |
| `POST /api/projects/:id/cards` | Entwicklung, Leitung | Karte anlegen (201); Obergrenzen des Projekts gelten für Entwicklung |
| `GET /api/cards/:id` | Projektmitglied | Karte mit Kommentaren, Verlauf, Abhängigkeiten |
| `PATCH /api/cards/:id` | Entwicklung, Leitung | Karte ändern (nur genannte Felder); optional `expected`, siehe unten |
| `PATCH /api/cards/:id/agent-config` | Entwicklung, Leitung | Agent-Einstellungen der Karte zusammenführen; `null` entfernt eine Einstellung |
| `POST /api/cards/:id/move` | Entwicklung, Leitung | Karte in eine Spalte verschieben (`column_id`, `after_id`, `before_id`) |
| `GET /api/cards/:id/comments` | Projektmitglied | Kommentare; Meldungen von Runlane tragen zusätzlich `code` und `params` |
| `POST /api/cards/:id/comments` | Entwicklung, Prüfung, Leitung | Kommentar anlegen (201, `body`) |
| `GET /api/cards/:id/events` | Projektmitglied | Verlauf der Karte |
| `GET /api/cards/:id/attachments` | Projektmitglied | Anhänge der Karte (`id`, `filename`, `mime_type`, `size`, `created_at`) |
| `POST /api/cards/:id/attachments` | Entwicklung, Leitung | Datei anhängen (201); siehe [Anhänge](#anhänge) |
| `GET /api/attachments/:id` | Projektmitglied | Inhalt; Bilder werden angezeigt, alles andere als Download |
| `DELETE /api/attachments/:id` | Entwicklung, Leitung | Anhang löschen (204), mit Eintrag im Verlauf |
| `GET /api/cards/:id/runs` | Projektmitglied | Läufe der Karte |
| `POST /api/cards/:id/runs` | Entwicklung, Leitung | Lauf starten (201) |
| `POST /api/cards/:id/agent-review` | Besitzer | Das letzte Ergebnis von einem zweiten Agenten nur lesend prüfen lassen (201 `{ ref }`); 409 `runs.nothing_to_review`, `runs.review_running` |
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

## Anhänge

`POST /api/cards/:id/attachments?name=fehler.png` mit den Rohdaten als Body und `Content-Type: application/octet-stream` (andere Typen: 415). Höchstens 10 MB je Datei und 20 Dateien je Karte. Erlaubt: PNG, JPEG, WebP, GIF, PDF, TXT, MD, CSV, JSON, LOG; der Inhalt muss zur Endung passen. SVG und HTML werden abgelehnt. Fehler: `attachments.too_large` (413), `attachments.type` (415), `attachments.limit` (409), `attachments.empty` (400).

```
curl -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/octet-stream" \
  --data-binary @fehler.png "https://run.example.org/api/v1/cards/DEMO-3/attachments?name=fehler.png"
```

## Suche

`q` bei `GET /api/cards` und am Board sucht als Teilstring in Kennung, Titel, Beschreibung, Akzeptanzkriterien und
Kommentaren. Gefunden werden nur Karten aus Projekten, die der Aufrufer sehen darf.

## Gleichzeitige Änderungen

`PATCH /api/cards/:id` nimmt optional `expected` an: `updated_at` (gelesene Version) und je geändertem Feld den gelesenen Wert. Hat sich eines dieser Felder inzwischen geändert, antwortet der Server mit 409 `board.card_changed` und ändert nichts; `details.fields` nennt die Felder, `details.card` den aktuellen Stand. Andere Felder dürfen sich geändert haben. Nur `updated_at` ohne Feldwerte lehnt jede Änderung an einem veralteten Stand ab. Ohne `expected` wird wie bisher ungeprüft geschrieben.

```json
{ "body": "Neu", "expected": { "updated_at": "2026-01-01T10:00:00.000Z", "body": "Alt" } }
```

Siehe auch [Board](board.md).
