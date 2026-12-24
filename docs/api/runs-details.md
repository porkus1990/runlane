# Läufe: Details und Aktionen

Ergänzung zu [Läufe](runs.md): Ereignisse, Livestrom, Steuerung und Terminal eines Laufs.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/runs` | angemeldet (sichtbare Projekte) | Läufe (sichtbare Projekte, seitenweise) |
| `GET /api/runs/:id` | Projektmitglied | Ein Lauf |
| `GET /api/runs/:id/events` | Projektmitglied | Ereignisse (`after`, `limit`) |
| `GET /api/runs/:id/stream` | Projektmitglied | Livestrom (SSE) eines Laufs |
| `POST /api/runs/:id/cancel` | Entwicklung, Leitung | Abbrechen |
| `POST /api/runs/:id/retry` | Entwicklung, Leitung | Neu starten (201) |
| `POST /api/runs/:id/rework` | Entwicklung, Leitung | Nacharbeit mit `feedback` und/oder Zeilenhinweisen `comments` (201) |
| `GET /api/runs/:id/diff` | Projektmitglied | Änderungen des Laufs |
| `PUT /api/runs/:id/diff` | Runner-Token des Laufs | Änderungen speichern |
| `POST /api/runs/:id/input` | Entwicklung, Leitung | Eingabe an einen wartenden Lauf (`text`) |
| `POST /api/runs/:id/interrupt` | Besitzer (Sitzung) | Lauf unterbrechen (nur Besitzer) |
| `GET /api/runs/:id/terminal` | Besitzer (Sitzung) | WebSocket des Web-Terminals (nur Besitzer, Herkunft geprüft) |
| `GET /api/events` | angemeldet (sichtbare Projekte) | Server-Sent Events für Live-Aktualisierungen; Pfad unverändert |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).

```
curl -X POST -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/json" \
  -d '{"feedback":"Bitte zusätzlich Tests ergänzen."}' https://run.example.org/api/v1/runs/01JF0000000000000000000003/rework
```
