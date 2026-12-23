# Diagnose und System

Betriebsdaten für den Besitzer. Sonden (`/health`, `/ready`, `/metrics`) liegen außerhalb von `/api` und gehören nicht zum Vertrag, siehe [Betrieb](../betrieb.md).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/diagnostics` | Besitzer (Sitzung) | Hinweise und Prüfungen (Schlüssel, Runner, Aufbewahrung, Plugins ...) |
| `GET /api/diagnostics/sync` | Besitzer (Sitzung) | Abgleichquellen mit Zeitplan, die seit mindestens zwei Intervallen und einer Stunde keinen Erfolg hatten: `stale[{source_id, name, last_success_at, reason}]`; `reason` ist die Fehlerart oder `not_run` |
| `GET /api/diagnostics/export` | Besitzer (Sitzung) | Diagnose als Datei, ohne Geheimnisse |
| `GET /api/updates` | Besitzer (Sitzung) | Stand der Updateprüfung |
| `POST /api/updates/check` | Besitzer (Sitzung) | Updateprüfung anstoßen |
| `POST /api/retention/preview` | Besitzer (Sitzung) | Probelauf der Aufbewahrung: Zählung je Tabelle, nichts wird gelöscht |
| `GET /api/audit-log/export` | Besitzer (Sitzung) | Audit-Log als Datei |
| `GET /api/openapi.json` | angemeldet (sichtbare Projekte) | Dieser Vertrag als OpenAPI 3.1 (jedes angemeldete Konto) |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).
