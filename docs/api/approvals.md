# Freigabe-API (AP 3.1)

Anmeldung, Fehlerformat und `snake_case` wie in [board.md](board.md). `Approval` steht in `packages/shared`
(`entities/approval.ts`).

## Ablauf

Ein Agent wartet nie: Er fordert an, beendet seinen Zug, der Lauf steht auf `awaiting_approval` ohne Job und Runner
(zählt gegen keine Grenze und keine Laufzeit). Die Entscheidung beendet ihn (`exit_reason: decided`) und startet
einen Folgelauf, der die Sitzung fortsetzt. Ablehnen ohne Hinweis beendet den Lauf (`cancelled`, `rejected`).
Nach Ablauf (Standard 24 h) bleibt der Lauf pausiert, bis jemand `resume` aufruft.

## `request`

| Feld | Inhalt |
|---|---|
| `title` | Überschrift |
| `preview` | `email`, `event`, `diff`, `plan`, `json` |
| `hash` | SHA-256 über genau den Aufruf; die Entscheidung nennt ihn |
| `plugin_id`, `tool`, `effect`, `input` | Plugin-Aufruf (`original_input`, falls geändert) |
| `text`, `details` | Anfrage des Agents (Plan, Diff …) |
| `level` | Freigabestufe des Laufs |
| `used_at` | wann der freigegebene Aufruf ausgeführt wurde (einmalig) |

## Endpunkte

| Methode und Pfad | Body / Query | Antwort |
|---|---|---|
| `GET /api/approvals` | `status?`, `card?` (ID oder Kennung), `open=1` (offen oder pausiert), `limit?` | `{ approvals }`, neueste zuerst, je mit `card`, `project`, `paused` |
| `GET /api/approvals/:id` | | `{ approval }` |
| `POST /api/approvals/:id/decision` | `{ decision: "approved"\|"rejected", hash, note?, input?, locale? }` (`locale` für die Spalten eines neu angelegten Projekts); nur Browser-Sitzung | `{ approval }` |
| `POST /api/approvals/:id/resume` | nur Browser-Sitzung | `{ run }` |
| `GET/PATCH /api/approval-settings` | `{ ttl_hours }` (1–720); Ändern nur Browser-Sitzung | `{ ttl_hours }` |
| `POST /api/mcp/gateway/request`, `/take` | Lauf-Token; das Plugin-Gateway im Server nutzt den Dienst direkt (D-270) | `{ decision, approval_id?, input?, hash?, note? }` |

Fehler (409): `approvals.expired`, `approvals.decided`, `approvals.changed`, `approvals.locked`,
`approvals.not_expired`.

## Benachrichtigungen (für AP 3.5)

- Im Server: `onApproval(app.ctx, (notice) => …)` aus `apps/server/src/approvals/store.ts`;
  `notice = { type: "requested"|"decided"|"expired", approval, card_ref, card_title, path }`.
- SSE (`/api/events`): `approval.requested|decided|expired` mit `{ approval_id, card_ref, status }`.
- `path` (`/approvals/<id>`) öffnet die Freigabe mit den drei Knöpfen.
