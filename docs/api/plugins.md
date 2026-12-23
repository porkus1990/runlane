# Plugins

Plugins sind Code, der auf dem Server läuft: nur der Besitzer in der Browser-Sitzung installiert sie. Siehe [Plugins](../PLUGINS.md).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/plugins` | angemeldeter Browser | Installierte Plugins |
| `POST /api/plugins/preview` | Besitzer (Sitzung) | Plugin-Quelle prüfen (Manifest, Prüfsumme) ohne Installation |
| `POST /api/plugins` | Besitzer (Sitzung) | Plugin installieren (201); Prüfsumme des gezeigten Codes mitsenden |
| `POST /api/plugins/:id/enable` | Besitzer (Sitzung) | Aktivieren |
| `POST /api/plugins/:id/disable` | Besitzer (Sitzung) | Deaktivieren |
| `DELETE /api/plugins/:id` | Besitzer (Sitzung) | Entfernen (204) |
| `GET /api/plugins/sources` | Besitzer (Sitzung) | Erlaubte Quellen (`policy: null` = alle) |
| `PUT /api/plugins/sources` | Besitzer (Sitzung) | Erlaubte Quellen setzen |
| `GET /api/plugins/:id/ui/:index` | angemeldeter Browser | Dokument für den abgeschotteten Rahmen eines Plugin-Bereichs |
| `GET /api/mcp/plugins` | öffentlich (eigener Schutz) | MCP-Endpunkt für Plugins (Streamable HTTP, eigenes Bearer-Token) |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). Plugin-Fehler: `plugins.*` (u. a. Quelle nicht erlaubt, Prüfsumme weicht ab).
