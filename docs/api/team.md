# Team und Projektlöschung

Nur der Besitzer in der Browser-Sitzung; API-Tokens und Mitglieder erhalten 403. Siehe [Datenfluss](../datenfluss.md).

## `GET /api/team/:id/export`

Alle personenbezogenen Daten des Mitglieds als JSON: `account`, `identity` (ohne Geheimnisse), `memberships`, `sessions` (ohne Token-Hashes), `password_resets`, `assigned_cards`, `comments`, `card_events`, `approvals_decided`, `audit_entries` (geschwärzt). Audit-Ereignis `team.exported`.

## `DELETE /api/team/:id`

Body (optional): `{"mode": "remove" | "anonymize"}`, Standard `remove`. Antwort 204. Der letzte Besitzer kann nicht entfernt werden (409 `auth.last_owner`). Audit-Ereignis `team.removed` (Ziel: ID, Detail: Modus). Verlauf bleibt erhalten und zeigt bei `remove` den Platzhalter `user:deleted`.

## `DELETE /api/projects/:id`

Body: `{"confirm": "<Kürzel des Projekts>"}`; ohne passendes Kürzel 400 `board.confirm_mismatch`. Nur Besitzer-Sitzung, nicht per Token, ein Archivieren ist nicht mehr nötig. Laufende Läufe werden abgebrochen, danach werden Zeilen, Anhangsdateien und die Dateien des eingebauten Runners entfernt. Audit-Ereignisse `project.deleted` (Zahlen je Tabelle) und `project.files_deleted` (Zahlen je Dateiart), ohne Inhalte.

## `PUT /api/team/:id/projects/:project`

Projektrolle eines Mitglieds setzen: Body `{ "role": "viewer" | "developer" | "reviewer" | "lead" | null }`, `null` entzieht den Zugang. Eine Änderung beendet die Sitzungen des Mitglieds und steht im Audit-Log. Nur Besitzer.

## `POST /api/team/:id/reset-link`

Einmal-Link zum Zurücksetzen des Passworts (201): Antwort `{ "url": "https://run.example.org/reset#token=...", "expires_at": "..." }`, 60 Minuten gültig, ein neuer Link ersetzt offene ältere. Das Token steht im Fragment, nie in einem Logeintrag. Mit erzwungener Firmenanmeldung 400 `auth.sso_required`. Eingelöst wird er über `POST /api/auth/reset`, siehe [Anmeldung](auth.md).

## `POST /api/team/migrate-access`

Upgrade von Alpha 1: ordnet Mitglieder ohne Projektmitgliedschaft einem Projekt zu. Body `{ "project_id": "...", "role": "viewer" | "developer" | "reviewer" | "lead", "user_ids": ["..."], "dry_run": false }`; ohne `user_ids` alle betroffenen Mitglieder, `dry_run: true` ändert nichts. Antwort `{ "dry_run", "assigned", "skipped", "remaining" }`. Wer im Projekt schon Mitglied ist, behält die Rolle (idempotent). Unbekanntes Projekt oder Mitglied 404. Audit-Ereignis `team.access_migrated` (Rolle, Anzahl, IDs, keine Namen). Nur Besitzer.
