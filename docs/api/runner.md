# Runner

Runner führen Läufe aus. Sie verbinden sich per WebSocket mit dem Server (Pfad unverändert, weil Runner ihn konfiguriert haben).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/runners` | Besitzer, globales Token | Registrierte Runner |
| `POST /api/runners/worker-tokens` | Schreib-Token des Projekts | Einmal-Token für einen Worker (an Projekt und Lauf gebunden, kurz gültig) |
| `GET /api/runners/ws` | Runner-Token | WebSocket der Runner (Token mit Bereich `runner`) |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). Doppelte Verbindung mit demselben Token: `runner.token_in_use`.

```
curl -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/json" \
  -d '{"project_id":"01JF0000000000000000000002","run_id":"01JF0000000000000000000003"}' \
  https://run.example.org/api/v1/runners/worker-tokens
```
