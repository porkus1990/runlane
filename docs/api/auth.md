# Anmeldung und Sitzungen

Einrichtung des ersten Besitzers, Login, Passwort und die eigenen Sitzungen. Sitzungen laufen über ein Cookie, API-Zugriffe über Tokens (siehe [Tokens](tokens.md)).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/auth/status` | öffentlich (eigener Schutz) | Ist die Einrichtung offen? Für den Anmeldebildschirm |
| `POST /api/auth/setup` | öffentlich (eigener Schutz) | Ersten Besitzer anlegen (nur mit Einrichtungs-Token) |
| `POST /api/auth/login` | öffentlich (eigener Schutz) | Anmelden, setzt das Sitzungs-Cookie; gedrosselt |
| `POST /api/auth/logout` | eigenes Konto | Sitzung beenden |
| `GET /api/auth/me` | eigenes Konto | Eigenes Konto (`user` oder `null`) |
| `POST /api/auth/password` | eigenes Konto | Eigenes Passwort ändern (`current_password`, `new_password`); beendet die anderen Sitzungen |
| `POST /api/auth/reset` | öffentlich (eigener Schutz) | Passwort mit Einmal-Link zurücksetzen (`token`, `new_password`); gleiche Antwort bei ungültigem Link |
| `GET /api/auth/sessions` | eigenes Konto | Eigene Sitzungen (Gerät, letzte Aktivität, gekürzte Adresse, `current`) |
| `DELETE /api/auth/sessions` | eigenes Konto | Alle anderen eigenen Sitzungen beenden (204) |
| `DELETE /api/auth/sessions/:id` | eigenes Konto | Eine eigene Sitzung beenden (204) |
| `GET /api/auth/oidc/start` | öffentlich (eigener Schutz) | Firmenanmeldung starten (Weiterleitung zum Identitätsanbieter) |
| `GET /api/auth/oidc/callback` | öffentlich (eigener Schutz) | Rückkehr vom Identitätsanbieter; Pfad unverändert, weil er dort eingetragen ist |

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat). Login: `auth.invalid_credentials` (401), `auth.locked` (429 mit `Retry-After`). Mit `must_change_password` ist nur Passwort ändern, Abmelden und `GET /api/auth/me` erlaubt (`auth.password_change_required`, 403).

```
curl -c jar -H "Origin: https://run.example.org" -H "Content-Type: application/json" \
  -d '{"email":"anna@example.org","password":"ein-langes-passwort"}' https://run.example.org/api/v1/auth/login
```
