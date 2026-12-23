# Einstellungen und Automatik

Instanzweite Voreinstellungen. Ändern darf meist nur die angemeldete Browser-Sitzung des Besitzers.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/automation` | Besitzer, globales Token | Zustand der Automatik (Läufe starten automatisch) |
| `PATCH /api/automation` | Besitzer (Sitzung) | Automatik ein- oder ausschalten |
| `GET /api/models` | Besitzer, globales Token | Modellwahl je Ausführer |
| `PUT /api/models` | angemeldeter Browser | Modellregeln ersetzen |
| `GET /api/new-project-settings` | Besitzer, globales Token | Voreinstellungen für neue Projekte |
| `PUT /api/new-project-settings` | angemeldeter Browser | Voreinstellungen ändern |
| `GET /api/approval-settings` | Besitzer, globales Token | Gültigkeit von Freigaben (`ttl_hours`) |
| `PATCH /api/approval-settings` | Besitzer (Sitzung) | Gültigkeit ändern (Besitzer) |
| `GET /api/cloud` | Besitzer, globales Token | Zustand des Cloud-Ausführers |
| `PUT /api/cloud` | angemeldeter Browser | Cloud-Ausführer ein- oder ausschalten (kostet Geld; nur Sitzung) |
| `POST /api/cloud/check` | angemeldeter Browser | Repository für den Cloud-Ausführer prüfen |
| `GET /api/schedule` | Besitzer, globales Token | Zeitplan |
| `PATCH /api/schedule` | angemeldeter Browser | Nachholen (`catch_up`) ändern |
| `POST /api/schedule/preview` | Besitzer, globales Token | Nächste Termine eines Zeitplans berechnen |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).

```
curl -X PATCH -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/json" -d '{"catch_up":true}' https://run.example.org/api/v1/schedule
```
