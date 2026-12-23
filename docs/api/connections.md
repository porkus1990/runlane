# Verbindungen und Google

Verbindungen speichern Zugänge (Git-Anbieter, Anthropic, OpenAI, ntfy ...). Schlüssel liegen verschlüsselt im Tresor und werden nie zurückgegeben.

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/connections` | Besitzer (Sitzung) | Verbindungen ohne Geheimnisse |
| `POST /api/connections` | Besitzer (Sitzung) | Verbindung anlegen (201; `type`, `name`, `config`, `secret`) |
| `PATCH /api/connections/:id` | Besitzer (Sitzung) | Name, Konfiguration oder Schlüssel ändern |
| `DELETE /api/connections/:id` | Besitzer (Sitzung) | Verbindung löschen (204) |
| `POST /api/connections/:id/check` | Besitzer (Sitzung) | Zugang prüfen |
| `GET /api/connections/claude-login` | Besitzer (Sitzung) | Anmeldestand des Claude-Zugangs |
| `GET /api/connections/codex-login` | Besitzer (Sitzung) | Anmeldestand des Codex-Zugangs |
| `POST /api/connections/:id/google/authorize` | Besitzer (Sitzung) | Google-Freigabe starten (Weiterleitungsadresse) |
| `GET /api/google` | Besitzer (Sitzung) | Von Plugins angefragte Google-Rechte |
| `GET /api/google/callback` | Besitzer (Sitzung) | Rückkehr von Google; Pfad unverändert, weil er dort eingetragen ist |
| `POST /api/plugin-token` | öffentlich (eigener Schutz) | Ticket eines Plugins gegen ein Google-Token tauschen; Ticket ist die Berechtigung |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).

```
curl -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/json" \
  -d '{"type":"github","name":"GitHub Firma","secret":"ghp_beispielbeispiel"}' https://run.example.org/api/v1/connections
```
