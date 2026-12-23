# MCP und Gateway

Der MCP-Endpunkt und das Gateway für Agenten prüfen ein eigenes Bearer-Token; die Pfade bleiben unverändert, weil Clients sie konfiguriert haben.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/mcp` | öffentlich (eigener Schutz) | MCP-Endpunkt (Streamable HTTP) |
| `POST /api/mcp` | öffentlich (eigener Schutz) | MCP-Endpunkt |
| `DELETE /api/mcp` | öffentlich (eigener Schutz) | MCP-Sitzung beenden |
| `POST /api/mcp/gateway/request` | öffentlich (eigener Schutz) | Agent bittet das Gateway um eine Aktion (löst ggf. eine Freigabe aus) |
| `POST /api/mcp/gateway/take` | öffentlich (eigener Schutz) | Freigegebene Aktion abholen (`approval_id`) |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).
