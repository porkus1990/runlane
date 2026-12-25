# Import

Repositories aus einem Git-Anbieter als Projekte übernehmen und Boards aus dem Cockpit importieren. Läufe des Imports laufen als Auftrag mit Zustand.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/import/repos` | Besitzer, globales Token | Repositories einer Verbindung (`connection_id`) |
| `POST /api/import/resolve` | Besitzer, globales Token | Text mit Repository-Adressen auflösen (`connection_id`, `text`) |
| `POST /api/import/scan` | Besitzer, globales Token | Ordner eines Runners nach Repositories durchsuchen (`runner_id`) |
| `GET /api/imports` | Besitzer, globales Token | Importaufträge |
| `POST /api/imports` | Besitzer, globales Token | Auftrag anlegen (`repos`, 1 bis 100) |
| `GET /api/imports/:id` | Besitzer, globales Token | Ein Auftrag |
| `PATCH /api/imports/:id` | Besitzer, globales Token | Gruppierung ändern |
| `DELETE /api/imports/:id` | Besitzer, globales Token | Auftrag verwerfen (204) |
| `POST /api/imports/:id/suggest-groups` | Besitzer, globales Token | Gruppen vorschlagen lassen |
| `POST /api/imports/:id/analyze` | Besitzer, globales Token | Repositories analysieren |
| `POST /api/imports/:id/apply` | angemeldeter Browser | Vorschlag anwenden (nur Sitzung); `groups[].titles` setzt je Karte einen kürzeren Titel, das Original steht dann in der Beschreibung |
| `POST /api/cockpit-import/preview` | angemeldeter Browser | Cockpit-Dateien prüfen (nur Sitzung, veraltet) |
| `POST /api/cockpit-import` | angemeldeter Browser | Ausgewählte Karten importieren (nur Sitzung, veraltet); `locale` für neue Spalten |

**Veraltet:** Die beiden Cockpit-Routen sind ein Alias (SY-8): Antwort und Verhalten bleiben, jede Antwort trägt `Deprecation: true` und `Link: </api/sync/connectors>; rel="successor-version"`. Sie lesen die Dateien mit der Voreinstellung und Zuordnung `personal-cockpit` des Konnektors `git-files`. Neu verbinden Sie das Cockpit als Quelle: [Personal Cockpit als Sync-Quelle](../sync/cockpit.md) und [Sync-API](sync.md).

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).
