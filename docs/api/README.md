# API

Runlane hat eine HTTP-API unter `/api/v1`. Der Vertrag steht maschinenlesbar in [`openapi.json`](openapi.json) (OpenAPI 3.1, erzeugt aus den Routen und Zod-Schemas des Servers) und wird angemeldeten Konten auch als `GET /api/v1/openapi.json` ausgeliefert.

## Seiten

| Bereich | Seite |
|---|---|
| Anmeldung, Sitzungen, Passwort | [auth](auth.md) |
| Team und Rollen | [team](team.md) |
| API-Tokens | [tokens](tokens.md) |
| Projekte, Repositories | [projects](projects.md) |
| Board, Karten, Kommentare, Spalten | [board](board.md), [cards](cards.md) |
| Läufe | [runs](runs.md), [runs-details](runs-details.md) |
| Freigaben | [approvals](approvals.md) |
| Zeitplan | [schedule](schedule.md) |
| Issues, Git, Pull Requests | [issues-git](issues-git.md) |
| Verbindungen, Google | [connections](connections.md) |
| Plugins | [plugins](plugins.md) |
| Benachrichtigungen | [notifications](notifications.md) |
| Runner | [runner](runner.md) |
| Einstellungen, Automatik, Cloud | [settings](settings.md) |
| Diagnose, Updates, Aufbewahrung | [diagnostics](diagnostics.md), [updates](updates.md), [audit-log](audit-log.md) |
| Import | [import](import.md) |
| Sync mit anderen Systemen | [sync](sync.md) |
| Planung, Kosten, Konnektoren, Kopplung | [planung-kosten-konnektoren](planung-kosten-konnektoren.md) |
| MCP und Gateway | [integrations](integrations.md) |

Englische Kurzfassung: [../en/api.md](../en/api.md).

## Versionierung

- Die aktuelle Version ist `v1`: `https://<server>/api/v1/...`.
- Der Pfad ohne Version (`/api/...`) ist ein **veralteter Alias** derselben Routen. Er läuft durch dieselbe Anmeldung und Rechteprüfung. Seine Antworten tragen `Deprecation: true` und `Link: </api/v1/...>; rel="successor-version"`.
- Pfade, die Außenstehende eingetragen haben, bleiben unverändert erreichbar und tragen den Header nicht: Webhooks (`/api/webhooks/...`), Runner-WebSocket (`/api/runners/ws`), Live-Ereignisse (`/api/events`), MCP (`/api/mcp...`), OIDC- und Google-Rückkehr, `plugin-token`. Sie gelten zusätzlich unter `/api/v1`. Weiterleitungsadressen bei Identitätsanbietern ändern sich nicht.
- Die Oberfläche nutzt vorerst den Alias (die Browser-Tests hängen daran); Skripte und Integrationen sollten `/api/v1` verwenden.

## Kompatibilitätsversprechen

Innerhalb von `v1` ändert sich nichts rückwärts-inkompatibel: Felder, Routen und Statuscodes werden nicht entfernt, Typen nicht geändert. Neue Felder, Routen und Statuscodes sind jederzeit möglich; Clients müssen unbekannte Felder ignorieren. Der Unit-Test `apps/server/src/openapi/openapi.test.ts` vergleicht den Vertrag mit `openapi.baseline.json` und scheitert bei jedem Verlust.

Soll etwas entfallen:

1. Im Changelog ankündigen und in `openapi.json` als `deprecated` kennzeichnen.
2. Mindestens **zwei Nebenversionen** lang unverändert weiter liefern (Header `Deprecation`, bei bekanntem Datum zusätzlich `Sunset`).
3. Erst danach entfernen, bei einem Bruch eine neue Hauptversion `/api/v2` einführen und `v1` weiter bedienen.
4. Jede Änderung am Vertrag steht im [Changelog](../../CHANGELOG.md). Absichtliche Brüche erneuern `openapi.baseline.json` mit `node scripts/openapi-generate.ts --baseline` im selben Commit und nennen den Grund im Changelog.

## Vertrag erzeugen

`pnpm openapi:generate` schreibt `docs/api/openapi.json` aus der echten Routentabelle (jede Route unter `/api`, Rolle aus `auth/access.ts`). Der Test prüft, dass die eingecheckte Datei aktuell ist und jede Route enthält. Schemas ordnet `apps/server/src/openapi/schemas.ts` den Routen zu; Routen ohne Eintrag stehen mit einem allgemeinen Objekt im Vertrag (aktuell ein Teil, Ausbau ist unkritisch und additiv).

## Fehlerformat

Jeder Fehler hat dieselbe Form (unverändert seit der Alpha):

```json
{ "error": { "code": "auth.forbidden", "message": "Keine Projektberechtigung.", "details": null }, "request_id": "d1c0..." }
```

`code` ist stabil (`<bereich>.<name>`), `message` deutsch, `details` optional (z. B. Feldliste bei `common.validation`), `request_id` entspricht dem Header `X-Request-Id` und führt den Betreiber zur Logzeile. Häufige Statuscodes: 400 `common.validation`, 401 `auth.required`, 403 `auth.forbidden`, 404 `common.not_found`, 429 `common.rate_limited` (mit `Retry-After`), 500 `common.internal`.

## Anmeldung

Browser: Sitzungs-Cookie (Schreibzugriffe brauchen die erlaubte Herkunft). Skripte: `Authorization: Bearer <Token>`, siehe [tokens](tokens.md). Die Rolle je Route steht in jeder Seite und im Vertrag (`x-runlane-class`).
