# Planung, Kosten, Konnektoren und Kopplung

Übersicht der Routen mit der nötigen Rolle. Die Pfade gelten auch unter `/api/v1`; Felder und Statuscodes stehen im Vertrag [`openapi.json`](openapi.json).

## Planung, Wissen und Freigabe von Plänen

| Route | Rolle |
|---|---|
| `GET /api/plans/:id` | Mitglied des Projekts (jede Rolle) |
| `POST /api/plans/:id/accept` | Projektrolle Prüfer oder Leitung |
| `POST /api/plans/:id/approve` | Projektrolle Leitung |
| `POST /api/plans/:id/dispatch` | Projektrolle Leitung |
| `POST /api/plans/:id/pause` | Projektrolle Leitung |
| `POST /api/plans/:id/revisions` | Projektrolle Entwickler oder Leitung |
| `POST /api/plans/:id/revoke-handoff` | Projektrolle Prüfer oder Leitung |
| `POST /api/plans/:id/start` | Projektrolle Leitung |
| `GET /api/projects/:id/knowledge` | Mitglied des Projekts (jede Rolle) |
| `POST /api/projects/:id/knowledge` | Projektrolle Leitung |
| `GET /api/projects/:id/plan-output` | Mitglied des Projekts (jede Rolle) |
| `POST /api/projects/:id/plan-output` | Projektrolle Entwickler oder Leitung |
| `PUT /api/projects/:id/plan-start-policy` | Projektrolle Leitung |
| `GET /api/projects/:id/plans` | Mitglied des Projekts (jede Rolle) |
| `POST /api/projects/:id/plans` | Projektrolle Entwickler oder Leitung |

## Kosten und Preise

| Route | Rolle |
|---|---|
| `GET /api/automation/prices` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/automation/prices` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/models/report` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/projects/:id/cost-previews` | Projektrolle Entwickler oder Leitung |
| `GET /api/projects/:id/costs` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/projects/:id/costs/:attempt/reconcile` | nur Besitzer (angemeldete Sitzung) |

## Automations-Webhooks

| Route | Rolle |
|---|---|
| `GET /api/automation/webhook-deliveries` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/automation/webhook-deliveries/:id/retry` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/automation/webhooks` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/automation/webhooks` | nur Besitzer (angemeldete Sitzung) |
| `DELETE /api/automation/webhooks/:id` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/automation/webhooks/incoming/:id` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |

## Flows, Azure und Outlook

| Route | Rolle |
|---|---|
| `POST /api/flows/azure/check` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/azure/link` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/azure/saved` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/chat` | nur Besitzer (angemeldete Sitzung) |
| `DELETE /api/flows/chat/:id` | nur Besitzer (angemeldete Sitzung) |
| `PATCH /api/flows/chat/:id` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/chat/:id/check` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/draft` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/import` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/flows/outlook/capabilities` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/outlook/confirm` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/outlook/preview` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/outlook/read` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/flows/pending` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/preview` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/flows/reconcile` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/flows/reviews` | jedes angemeldete Konto; die Liste enthält nur sichtbare Projekte |
| `POST /api/flows/send` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/projects/:id/flow-review` | Projektrolle Prüfer oder Leitung |

## GitHub App, Microsoft Graph, Stripe

| Route | Rolle |
|---|---|
| `GET /api/github-apps` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/github-apps` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/github-apps/:id/bind` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/github-apps/:id/issues` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/github-apps/:id/issues` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/github-apps/:id/refresh` | nur Besitzer (angemeldete Sitzung) |
| `PUT /api/github-apps/:id/repositories` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/graph/callback` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/graph/connections` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/graph/connections` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/graph/connections/:id/authorize` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/graph/connections/:id/revoke` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/runner-git/credential` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |
| `POST /api/stripe/:id/events` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |
| `DELETE /api/stripe/:id/hook` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/stripe/:id/hook` | nur Besitzer (angemeldete Sitzung) |

## Runner koppeln und laden

| Route | Rolle |
|---|---|
| `GET /api/runners/download` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/runners/package` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/runners/pairing/approve` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/runners/pairing/cancel` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |
| `POST /api/runners/pairing/confirm` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |
| `POST /api/runners/pairing/inspect` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/runners/pairing/poll` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |
| `POST /api/runners/pairing/reject` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/runners/pairing/start` | ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route) |
| `GET /api/runners/readiness` | nur Besitzer (angemeldete Sitzung) |
| `DELETE /api/runners/session` | Runner-Token |
| `GET /api/runners/setup` | nur Besitzer (angemeldete Sitzung) |

## Beobachtung und Diagnose

| Route | Rolle |
|---|---|
| `POST /api/diagnostics/example` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/observability` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/observability/:project/grafana` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/observability/:project/prometheus` | nur Besitzer (angemeldete Sitzung) |

## Weitere

| Route | Rolle |
|---|---|
| `POST /api/api-tokens/:id/rotate` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/cards/:id/pull-request/accept` | nur Besitzer (angemeldete Sitzung) |
| `POST /api/cards/:id/resolve-external` | nur Besitzer (angemeldete Sitzung) |
| `GET /api/workspace` | jedes angemeldete Konto; die Liste enthält nur sichtbare Projekte |
