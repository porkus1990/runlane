# API

[Deutsch](../api/README.md)

Runlane serves an HTTP API under `/api/v1`. The machine-readable contract is [`docs/api/openapi.json`](../api/openapi.json) (OpenAPI 3.1, generated from the server's routes and Zod schemas; `pnpm openapi:generate`). Logged-in accounts can also fetch it at `GET /api/v1/openapi.json`. The German pages in [`docs/api/`](../api/README.md) describe each area; this page is the outline.

## Versioning

- Current version: `v1`. The unversioned `/api/...` path is a deprecated alias of the same routes; it passes the same authentication and permission checks and answers with `Deprecation: true` and `Link: </api/v1/...>; rel="successor-version"`.
- Paths that external systems configured stay reachable unchanged and carry no deprecation header: webhooks, the runner WebSocket (`/api/runners/ws`), `/api/events`, MCP, OIDC and Google callbacks, `plugin-token`. They also work under `/api/v1`.
- Compatibility: within `v1` nothing is removed or retyped; new fields, routes and status codes may appear, so clients ignore unknown fields. A removal is announced in the changelog and served unchanged for at least two minor versions. A contract test compares the document with `docs/api/openapi.baseline.json`.

## Errors

`{ "error": { "code": "<area>.<name>", "message": "...", "details": ... }, "request_id": "..." }`. Codes are stable, messages are German, `request_id` equals the `X-Request-Id` header.

## Areas

Authentication and sessions, team, API tokens, projects, board/cards/comments/columns, runs, approvals, schedule, issues and pull requests, connections, plugins, notifications, runners, settings and automation, diagnostics and updates, import, sync with other systems (sources, boards, links, dry run, conflicts; German page [`docs/api/sync.md`](../api/sync.md)), MCP and gateway. Each route lists its required role in the contract (`x-runlane-class`).
