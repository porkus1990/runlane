# Sync: webhooks

Status: package SY-5. contract: [contract](contract.md), engine: [engine](engine.md). Code: `apps/server/src/sync/webhooks.ts`, `apps/server/src/modules/sync-hooks.ts`.

A webhook only tells Runlane "look again". A genuine call schedules **one pull of that link**. Nothing from the body of the call is ever applied to a card; data only arrives through the connector's `pull`.

## Set up

1. The connector must have the `webhook` capability (method `verifyWebhook`).
2. A lead or the owner calls `POST /api/v1/projects/:id/sync-links/:link/webhook-secret`. The answer holds the URL (`.../api/v1/sync/hooks/<link>`) and the secret. The secret is shown **only this once**; it is stored encrypted in the vault (connection type `sync_webhook`) and never in plain text in the database.
3. Enter URL and secret in the other system. Calling again renews the secret (the old one stops working at once); `DELETE` disables the webhook.

URL and secret differ per link. The URL must be reachable from outside (`RUNLANE_PUBLIC_URL`).

## What is checked

- The call needs no session and no token, only the signature. The connector checks it with `verifyWebhook(request)`; `request.secret` is the link's secret, `request.body` the raw text (at most 1 MiB). It returns `valid` and optionally `deliveryId` and `boardIds` (boards that changed; if the link's board is not among them there is no pull).
- **Uniform answer:** unknown link, disabled webhook, paused link or source, connector without the capability and a wrong signature all answer `404`, so the answer does not reveal which links exist.
- **Replay:** a known delivery id (`deliveryId`) schedules no further run. The cache is in memory, per link 24 hours and at most 1000 entries; only genuine calls are remembered. After a restart an old but still valid delivery can cause one extra pull, nothing more.
- **Throttle:** at most one triggered pull per link per 10 seconds; further calls in the window are merged into one pull at the end of the window. If the link is already running, the engine decides (`busy`).
- Rate limit per sender like the Git webhook (600 per minute).

## Observe

- Metric `runlane_sync_webhooks_total{result}` with `accepted`, `replay`, `throttled`, `rejected` (wrong signature) and `not_found` (everything else).
- No audit entry per call (noise). Audit only for `sync.webhook_secret_created` and `sync.webhook_secret_removed`, without the secret.
- Diagnostics notice `sync_webhook_rejected` when at least 20 calls with a wrong signature reached a configured webhook within 24 hours (wrong secret at the other system, or probing). The counter is in memory.

## Notes for connector authors

`verifyWebhook` must not throw for a wrong signature but return `valid: false`. Check the signature against the raw body with `request.secret` (constant time), never log or pass on the secret. If `secret` is missing the webhook is not set up: `valid: false`.

Limits: the body is passed on as UTF-8 text; systems that sign bytes that are not valid UTF-8 cannot be verified this way. Deleting a link does not remove the connection entry of its secret; it is harmless and can be deleted under connections.
