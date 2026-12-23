# Issues, Git und Pull Requests

Abgleich mit GitHub und GitLab: Issues werden zu Karten, Pull Requests folgen dem Lauf. Webhooks melden Änderungen sofort; der Webhook-Pfad bleibt unverändert, weil er beim Anbieter eingetragen ist.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `POST /api/projects/:id/issues/sync` | Besitzer, globales Token | Issues des Projekts jetzt abgleichen (veraltet: Header `Deprecation`, Nachfolger sind die Sync-Links, siehe [Sync-API](sync.md)) |
| `POST /api/pull-requests/sync` | Besitzer, globales Token | Pull-Request-Stand aller Projekte abgleichen |
| `GET /api/cards/:id/pull-request/review` | Prüfung, Leitung | Review-Stand des Pull Requests der Karte |
| `POST /api/cards/:id/pull-request/review` | Prüfung, Leitung | Review eintragen |
| `GET /api/cards/:id/pull-request/merge` | Besitzer (Sitzung) | Zusammenführen: Voraussetzungen prüfen |
| `POST /api/cards/:id/pull-request/merge` | Besitzer (Sitzung) | Pull Request zusammenführen (nur Besitzer) |
| `POST /api/webhooks/:provider/:id` | öffentlich (eigener Schutz) | Webhook von GitHub oder GitLab; geprüft über Signatur bzw. Token, nicht über Anmeldung |
| `POST /api/connections/:id/webhook` | Besitzer (Sitzung) | Adresse und Geheimnis für den Webhook erzeugen (Geheimnis wird nur einmal gezeigt) |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). Anbieterfehler kommen als `git.*` bzw. `issues.*`; ein ungültiger Webhook ergibt 401/404 ohne Details.

```
curl -X POST -H "Authorization: Bearer rl_beispiel" https://run.example.org/api/v1/projects/01JF0000000000000000000002/issues/sync
```
