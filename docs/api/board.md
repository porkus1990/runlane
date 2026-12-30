# Board-API (AP 1.1)

Alle Pfade brauchen eine Anmeldung (Sitzungs-Cookie oder `Authorization: Bearer <token>`; Lesen `api:read`, Ändern
`api:write`). Felder in `snake_case`, Zeiten in UTC. Fehler: `{ "error": { "code", "message", "details"? } }`.
Ungültige Eingaben: 400 `common.validation`; unbekannte Einträge: 404 `common.not_found`. Unbekannte Felder im Body
werden ignoriert. Die Typen `Project`, `Column`, `Card`, … und die Schemas stehen in `packages/shared`.

`:id` bei Projekten ist ID **oder** Kürzel (`demo`), bei Karten ID **oder** Kennung (`DEMO-3`). Spalten und Repos:
nur ID. Karten tragen in jeder Antwort zusätzlich `ref`.

Sortierfelder `sort` sind Fractional-Index-Schlüssel: immer mit `<`/`>` vergleichen, **nicht** mit `localeCompare`.
Listen kommen bereits sortiert.

Position (`after_id`, `before_id`, beide optional): `after_id` = Eintrag, hinter den es kommt; `before_id` = Eintrag,
vor den es kommt; beide leer = ans Ende. `after_id` hat Vorrang. Passt ein Nachbar nicht (mehr): 409
`board.invalid_neighbor`, dann neu laden.

## Projekte

| Methode und Pfad | Body / Query | Antwort |
|---|---|---|
| `GET /api/projects` | `archived=false` (Standard), `true`, `all` | `{ projects: (Project & { card_counts })[] }` |
| `POST /api/projects` | `slug`, `name`, `description?`, `icon?`, `color?`, `defaults?`, `rules?` | 201 `{ project, columns, repos }` |
| `GET /api/projects/:id` | | `{ project, columns, repos }` |
| `GET /api/projects/:id/people` | Leserecht auf das Projekt | `{ people: { id, name }[] }`: aktive Personen mit Zugriff, ohne E-Mail-Adressen |
| `GET /api/projects/:id/board` | | `{ project, columns, repos, cards }` (nicht archivierte Karten) |
| `PATCH /api/projects/:id` | Felder wie beim Anlegen, `archived` | `{ project }` |
| `PUT /api/projects/:id/limits` | Obergrenzen (ersetzt `defaults.limits`), nur Leitung und Besitzer | `{ project }` |
| `POST /api/projects/:id/move` | Position | `{ project }` |
| `DELETE /api/projects/:id` | nur archiviert, nur Browser-Sitzung | 204 |

`slug`: `^[a-z][a-z0-9-]*$`, höchstens 40 Zeichen; belegt: 409 `board.slug_taken`. `defaults` wird bei `PATCH` als
Ganzes ersetzt. `card_counts` zählt nicht archivierte Karten je Spaltenrolle: `{ "backlog": 2, "waiting": 1 }`.

**Obergrenzen (`defaults.limits`)**: alle Felder optional, unbekannte Felder werden mit 400 abgelehnt; `{}` entfernt die
Grenzen: `max_cost_usd`, `max_runtime_min`, `allowed_executors[]`, `allowed_models[]`, `allowed_tools[]`,
`allow_schedule` (`false` verbietet Entwicklern Zeitpläne), `allowed_runner_labels[]`. Entwicklung und projektgebundene
Tokens mit `api:write` dürfen die passenden Felder einer Karte (`agent_config.max_cost_usd`, `max_runtime_min`,
`executor`, `model`, `tools`, `runner_selector`, `schedule`) nur innerhalb ändern: sonst 403 `board.limit_exceeded` mit
`error.details.{ field, limit }`. `PATCH /api/projects/:id` lässt `defaults.limits` unverändert, wenn es fehlt.

```http
POST /api/projects
{ "slug": "demo", "name": "Demo" }
```

```json
{
  "project": { "id": "01J…", "slug": "demo", "name": "Demo", "archived": false, "sort": "a0", "next_card_number": 1 },
  "columns": [{ "id": "01J…", "name": "Ideen", "role": "backlog", "trigger": null, "sort": "a0" }],
  "repos": []
}
```

Standardspalten: Ideen (`backlog`), Bereit (`todo`), Umsetzung (`running`, Auslöser `start_run`), Wartet auf dich
(`waiting`), Review (`review`), Erledigt (`done`).

## Repos eines Projekts

| Methode und Pfad | Body | Antwort |
|---|---|---|
| `GET /api/projects/:id/repos` | | `{ repos }` |
| `POST /api/projects/:id/repos` | `provider`, `name`, `owner?`, `default_branch?` (`main`), `connection_id?`, `local_path?`, `runner_paths?`, `primary?` | 201 `{ repo }` |
| `PATCH /api/projects/:id/repos/:repoId` | Teilmenge davon | `{ repo }` |
| `DELETE /api/projects/:id/repos/:repoId` | | 204 |

Genau ein Repo ist `primary` (das erste automatisch). Fehler: 409 `board.repo_exists`, 400
`board.unknown_connection`. `owner` darf bei GitLab Untergruppen enthalten (`gruppe/unter`).

## Spalten

| Methode und Pfad | Body / Query | Antwort |
|---|---|---|
| `GET /api/projects/:id/columns` | | `{ columns }` |
| `POST /api/projects/:id/columns` | `name`, `role?` (`custom`), `wip_limit?`, `trigger?`, `collapsed?`, Position | 201 `{ column }` |
| `PATCH /api/columns/:id` | Teilmenge (ohne Position) | `{ column }` |
| `POST /api/columns/:id/move` | Position | `{ column }` |
| `DELETE /api/columns/:id` | `move_to=<column_id>` | 204 |

Enthält die Spalte Karten (auch archivierte) und fehlt `move_to`: 409 `board.column_not_empty` mit
`details: { cards, archived }`. Letzte Spalte: 409 `board.last_column`.

## Karten

| Methode und Pfad | Body / Query | Antwort |
|---|---|---|
| `GET /api/projects/:id/cards` | Filter | `{ cards }` |
| `GET /api/cards` | Filter, `limit?` (50, max. 200), `cursor?`; über alle nicht archivierten Projekte | `{ cards, next_cursor }` |
| `POST /api/projects/:id/cards` | `column_id`, `title`, alle Kartenfelder optional, Position | 201 `{ card }` |
| `GET /api/cards/:id` | | `{ card, comments, events, dependencies, dependents }` |
| `PATCH /api/cards/:id` | Kartenfelder, `archived` (nicht `column_id`) | `{ card }` |
| `POST /api/cards/:id/move` | `column_id`, Position | `{ card }` |
| `POST /api/projects/:id/cards/bulk` | `ids` (1 bis 200), `action` | `{ results }` |
| `GET /api/cards/:id/comments` | | `{ comments }` (älteste zuerst) |
| `POST /api/cards/:id/comments` | `body`, `kind?` (nur `comment`, sonst 422 `board.comment_kind`; Fragen, Antworten, Pläne und Zusammenfassungen schreiben nur Läufe, Antworten gehen an `POST /api/runs/:id/input`) | 201 `{ comment }` |
| `GET /api/cards/:id/events` | | `{ events }` (älteste zuerst) |

**Sammelaktion.** `action` ist genau eines: `{ "type": "move", "column_id", "confirm"? }` (ans Ende der Spalte),
`{ "type": "priority", "priority" }`, `{ "type": "add_label" | "remove_label", "label" }`, `{ "type": "archive" }`,
`{ "type": "restore" }`. Gehört eine Karte oder die Spalte nicht zum Projekt, ändert sich nichts (400
`board.unknown_card` / `board.unknown_column`). Sonst je Karte `{ id, ref, status: "changed" | "skipped", reason? }` mit
`reason` `running` (Archivieren bei offenem Lauf), `archived`, `unchanged`,
`confirm` (nach „Erledigt“ erst mit `confirm: true`: Lauf oder Pull Request offen) oder `refused`. Eine Sammelaktion startet nie
einen Lauf: Spaltenauslöser greifen nicht; eine wartende Karte, deren Abhängigkeiten so erledigt werden, bleibt liegen
(Kommentar auf der Karte); beim Wiederherstellen wird ein verstrichener einmaliger Zeitplan entfernt. Rechte wie beim
Ändern einer Karte.

Filter (kombinierbar): `column_id`, `role` (Status = Rolle der Spalte), `kind`, `priority`, `label` (mehrfach: alle
nötig), `assignee` (`agent`, `user` oder genau `agent:<profil>`), `q` (Kennung, Titel, Text), `archived` (`false`,
`true`, `all`).

`GET /api/cards` filtert, prüft Projektrechte (Mitgliedschaft bzw. Token-Projekt) und sortiert in SQL, Reihenfolge
`sort`, dann `id`. `next_cursor` ist `null` nach der letzten Seite, sonst mit `cursor=<next_cursor>` weiterlesen
(ungültig: 400 `board.invalid_cursor`). Der Antwortaufbau bleibt `{ cards }` plus `next_cursor`. `q` hat höchstens 200
Zeichen und ignoriert die Groß-/Kleinschreibung nur bei ASCII; `%` und `_` gelten wörtlich. `GET
/api/projects/:id/cards` liefert weiter alle Karten des Projekts ohne Seiten (das Board braucht sie vollständig).

`assignee` ist `null`, `agent:<profil>` oder `user:<id>`. Eine Person muss Zugriff auf das Projekt haben, sonst 400
`board.assignee_no_access`. Zuständigkeit startet keinen Lauf; das bestimmt allein `agent_config`.

```http
POST /api/projects/demo/cards
{ "column_id": "01J…", "title": "Login bauen", "labels": ["web"], "priority": "hoch" }
```

```json
{ "card": { "id": "01J…", "ref": "DEMO-1", "number": 1, "title": "Login bauen", "column_id": "01J…", "sort": "a0" } }
```

Verschieben zwischen zwei Karten (auch innerhalb derselben Spalte):

```http
POST /api/cards/DEMO-1/move
{ "column_id": "01J…", "after_id": "01J…", "before_id": "01J…" }
```

`dependencies` und `dependents`: `{ id, ref, title, column_id, archived, done }`. Abhängigkeiten setzt
`PATCH { "depends_on": ["<card id>", …] }` (ganze Liste). Fehler: 400 `board.invalid_dependency`, 409
`board.dependency_cycle`. Archivierte Karten lassen sich nicht verschieben (409 `board.card_archived`);
Wiederherstellen (`{ "archived": false }`) hängt sie ans Spaltenende.

Verlauf (`events[].type`): `created` `{ column_id }`, `moved` `{ from_column_id, from_column_name, to_column_id,
to_column_name, reason }` (nur bei Spaltenwechsel), `updated` `{ fields }`, `archived`, `restored`. `actor` und
`author`: `user:<id>`, `token:<id>`, `agent:<id>` oder `system`.

## Live-Ereignisse (`GET /api/events`)

`{ type, project_id, data }`; im Web `useServerEvent('card' | 'column' | 'project', …)`.

| `type` | `data` |
|---|---|
| `project.created`, `project.updated` (auch bei Repo-Änderungen) | `{ project }` |
| `project.deleted` | `{ id }` |
| `column.created`, `column.updated` | `{ column }` |
| `column.deleted` | `{ id }` |
| `card.created`, `card.updated` (auch Archivieren) | `{ card, actor }` |
| `card.bulk_changed` | `{ count, link_id }`: viele Karten haben sich durch einen Abgleich geändert, das Board neu laden |
| `card.moved` (auch nur neue Position) | `{ card, from_column_id, to_column_id, actor, reason }` |
| `card.commented` | `{ card_id, comment, actor }` |

Verschiebt das Löschen einer Spalte archivierte Karten, kommt dafür nur `column.deleted`.

## Für Server-Module (AP 2.x)

- `apps/server/src/board/cards.ts`: `createCard`, `moveCard`, `updateCard`, `addComment` (Parameter `app.ctx`,
  Akteur). Änderungen immer darüber, nicht direkt über das Repository.
- `apps/server/src/board/hooks.ts`: `onCardEntered(app, handler)` für Spalten-Auslöser. Feuert beim Anlegen und bei
  jedem Spaltenwechsel, nicht beim Umsortieren und nicht beim Löschen einer Spalte. Fehler im Handler werden nur
  geloggt. Der Trigger steht in `column.trigger`.
