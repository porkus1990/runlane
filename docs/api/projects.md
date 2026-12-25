# Projekte und Repositories

Projekte, ihre Repositories und Obergrenzen. Das Löschen entfernt alle Daten des Projekts (Bestätigung mit dem Kürzel).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json).

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/projects` | angemeldet (sichtbare Projekte) | Sichtbare Projekte (`archived`-Filter) |
| `POST /api/projects` | Besitzer, globales Token | Projekt anlegen (201); `locale` `de`\|`en` bestimmt die Spaltennamen, ohne Angabe `de` |
| `GET /api/projects/:id` | Projektmitglied | Ein Projekt (Befehlsfelder nur für Leitung und Besitzer) |
| `PATCH /api/projects/:id` | Besitzer, globales Token | Einstellungen ändern; Befehle und Freigabestufen nur durch den Besitzer (`auth.owner_only`) |
| `PUT /api/projects/:id/limits` | Leitung | Obergrenzen setzen |
| `POST /api/projects/:id/move` | Besitzer, globales Token | Projektreihenfolge ändern |
| `DELETE /api/projects/:id` | Besitzer (Sitzung) | Projekt mit allen Daten löschen (Body `confirm` = Kürzel; 204) |
| `GET /api/projects/:id/board` | Projektmitglied | Spalten und Karten in einer Antwort |
| `GET /api/projects/:id/repos` | Projektmitglied | Repositories des Projekts |
| `POST /api/projects/:id/repos` | Besitzer (Sitzung) | Repository anfügen (201) |
| `PATCH /api/projects/:id/repos/:repoId` | Besitzer (Sitzung) | Repository ändern |
| `DELETE /api/projects/:id/repos/:repoId` | Besitzer (Sitzung) | Repository entfernen (204) |

Archivieren (`PATCH` mit `archived: true`) wird mit 409 `board.project_busy` abgelehnt, solange ein Lauf wartet, arbeitet oder auf eine Antwort wartet. Ein archiviertes Projekt startet weder Läufe noch Zeitpläne.

Lokale Ordner: Läuft der eingebaute Runner, prüft `POST`/`PATCH …/repos` bei `provider: local` den Ordner. Die Antwort trägt dann `warning`: `path_missing` oder `not_a_repo`; gespeichert wird trotzdem. Mit `?check=true` wird bei einer Warnung nichts gespeichert, die Antwort ist `200 { "warning": ... }`.

Fehler: `auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Format siehe [README](README.md#fehlerformat).

```
curl -X PUT -H "Authorization: Bearer rl_beispiel" -H "Content-Type: application/json" \
  -d '{"max_cost_usd":5}' https://run.example.org/api/v1/projects/01JF0000000000000000000002/limits
```

## `PUT /api/projects/:id/plugin-grants`

Freigabe von Plugin-Werkzeugen je Projekt: Body `{ "tools": ["gmail.send"], "connections": ["<Verbindungs-ID>"] }`, die ganze Freigabe wird ersetzt, leere Listen heben sie auf. Nur der Besitzer in der Browser-Sitzung; die Änderung steht im Audit-Log (`project.plugin_grant_updated`). Antwort `{ "project": ... }`, der Stand steht in `project.defaults.plugin_grant`. `PATCH /api/projects/:id` ändert ihn nicht.

Arbeiten außer dem Besitzer weitere Mitglieder im Projekt, sind Werkzeuge von Plugins mit Verbindung ohne diese Freigabe gesperrt: Speichern einer Karte antwortet mit 403 `plugins.not_released` (`details.tools`), ein Lauf startet ohne das Werkzeug und nennt den Grund im Laufprotokoll. Ohne weitere Mitglieder ist keine Freigabe nötig.

## `PUT /api/projects/:id/four-eyes`

Vieraugenprinzip je Projekt: Body `{ "enabled": true }`. Nur Leitung und Besitzer in der Browser-Sitzung, kein Token; die Änderung steht im Audit-Log (`project.four_eyes_updated`). Antwort `{ "project": ... }`.
