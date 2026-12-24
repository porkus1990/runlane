# Lauf-API (AP 2.1)

Anmeldung, Fehlerformat und `snake_case` wie in [board.md](board.md). `Run` steht in `packages/shared`
(`entities/run.ts`); Listen und Antworten auf Aktionen liefern ihn **ohne `prompt`**, nur die Detailansicht mit.
`:id` bei Karten ist ID oder Kennung (`DEMO-3`), bei Läufen nur die ID.

## Endpunkte

| Methode und Pfad | Body / Query | Antwort |
|---|---|---|
| `GET /api/runs` | `card_id?`, `project_id?`, `status?` (mehrfach), `q?`, `limit?` (50, max. 200), `cursor?` | `{ runs: (RunSummary & { card: { id, ref, title } })[], next_cursor }`, neueste zuerst |
| `GET /api/runs/:id` | | `{ run, card: { id, ref, title } }` |
| `GET /api/cards/:id/runs` | | `{ runs, waiting_for: ["DEMO-1"], runs_today: { used, limit }, last_failure }` (ältester zuerst; `waiting_for`: offene Abhängigkeiten eines Auslösers; `runs_today`: gezählte Läufe gegen das Tageslimit; `last_failure`: `{ attempt, exit_reason, message? }` des zuletzt beendeten Laufs, wenn er gescheitert ist, sonst `null`) |
| `POST /api/cards/:id/runs` | | 201 `{ run }`: von Hand starten, unabhängig von der Spalte |
| `POST /api/cards/:id/criteria/suggest` | | 201 `{ card_id, run_id }`: nur lesender Lauf, der Kriterien vorschlägt; nichts wird gespeichert |
| `POST /api/runs/:id/cancel` | | `{ run }` (sofort `cancelled`) |
| `POST /api/runs/:id/retry` | | 201 `{ run }`: neuer Versuch mit neuer Sitzung, nur nach `failed`, `cancelled`, `timed_out` |
| `POST /api/runs/:id/rework` | `{ feedback?, comments? }`, eines von beiden | 201 `{ run }`: Nachbessern auf demselben Branch und derselben Sitzung, nur nach beendetem Lauf; `comments`: höchstens 50 `{ file, side: "old"\|"new", line, text }` zu Zeilen der gespeicherten Änderungen (sonst 422 `changes.line`) |
| `GET /api/runs/:id/diff` | | `{ diff: { files, more } \| null, branch, merge_command }`: Änderungen mit Zeilennummern; Pfade und Inhalte sind Text des Agents |
| `PUT /api/runs/:id/diff` | `{ epoch, diff }`, höchstens 2 MB | 204; nur das Runner-Token, dem der laufende Lauf gehört, mit passender Epoche |
| `GET /api/runs/:id/attachments/:attachment?epoch=` | | Inhalt eines Anhangs der Karte; nur das Runner-Token, dem der laufende Lauf gehört, mit passender Epoche |
| `POST /api/runs/:id/input` | `{ text }` | `{ run }`: Antwort auf eine Rückfrage (Status `needs_input`) |
| `GET /api/runs/:id/messages` | | `{ messages, waiting_for_check }`: Hinweise an den Agenten für die Karte dieses Laufs |
| `POST /api/runs/:id/messages` | `{ text, mode: 'after' \| 'now' }` | 201 `{ message, run }`, siehe unten |
| `DELETE /api/runs/:id/messages/:message` | | `{ message }`: wartenden Hinweis zurückziehen |
| `GET /api/runs/:id/events` | `after?` (-1), `limit?` (500, max. 2000) | `{ events: RunEventRecord[] }` |
| `GET /api/runs/:id/stream` | `after?` oder Header `Last-Event-ID` | SSE: gespeicherte Ereignisse, dann live |
| `GET /api/automation` | | `{ paused, daily_budget_usd, spent_today_usd, budget_warning, budget_exhausted, max_parallel, max_runs_per_card_per_day }` |
| `PATCH /api/automation` | `paused?`, `daily_budget_usd?` (`null` = keins), `max_parallel?`, `max_runs_per_card_per_day?`; nur Browser-Sitzung | wie `GET` |

Fehler (409, Präfix `runs.`): `active` (Karte hat schon einen Lauf), `daily_limit`, `not_ready` (`details.missing`),
`blocked_by` (`details.waiting`), `not_active`, `not_finished`, `not_waiting`, `runner_offline`; dazu
`board.card_archived`.

## Listen: Filter, Rechte, Seiten

`GET /api/runs` filtert, prüft Projektrechte und sortiert in SQL. Eingeschränkte Konten sehen nur Läufe ihrer
Projekte (Mitgliedschaft), projektgebundene Tokens nur Läufe ihres Projekts; ein fremdes Projekt erscheint nie, auch
nicht über Suche oder Cursor. Der Antwortaufbau bleibt `{ runs }`; neu ist `next_cursor` (`null` nach der letzten
Seite). Für die nächste Seite denselben Aufruf mit `cursor=<next_cursor>` wiederholen. Der Cursor ist undurchsichtig;
ein ungültiger liefert 400 `board.invalid_cursor`. Eine Gesamtzahl gibt es bewusst nicht (nicht billig).

`q` (höchstens 200 Zeichen) sucht als Teilstring in Kennung, Kartentitel, Ausführer, Modell, Status, Ergebnis-
Zusammenfassung und Nachrichten des Laufs. Die Groß-/Kleinschreibung wird nur für ASCII-Zeichen ignoriert; `%` und `_`
gelten wörtlich. Die Seitengröße ist höchstens 200 (vorher 500); die Oberfläche liest bei Bedarf mehrere Seiten.

## Ereignisse eines Laufs

`GET /api/runs/:id/stream` sendet je Ereignis `id: <seq>` und `data: <RunEventRecord>`. `seq` steigt, ist aber
**nicht lückenlos** (Runner-Ereignisse liegen auf Tausendern). Der Strom bleibt nach dem Ende offen; der Client
schließt ihn, wenn er ein `status` mit Endzustand sieht. `EventSource` setzt `Last-Event-ID` selbst.

`type` / `payload`: `status { status, reason? }`, `message { role, text }` (`user` = Antwort auf eine Rückfrage),
`tool_call { call_id, tool, input }`, `tool_result { call_id, output, is_error }`, `log { level, message }`,
`usage { cost_usd?, … }` (wie vom Executor gemeldet; maßgeblich sind die Kosten in `run.usage`),
`approval`, `artifact`.

## Globaler Strom (`GET /api/events`)

| `type` | `data` |
|---|---|
| `run.updated` (neu, Status, Arbeitsordner, Kosten) | `{ run: RunSummary, card_ref }` |
| `budget.warning` (einmal am Tag ab 80 %) | wie `GET /api/automation` |

Kartenbewegungen und Kommentare kommen wie gewohnt als `card.moved`, `card.commented`, `card.updated`.

## Verhalten

- **Auslöser:** Karte betritt eine Spalte mit `on_enter: start_run`. Unvollständig (`require_ready`): Kommentar, kein
  Lauf. Offene Abhängigkeiten: Kommentar „Wartet auf …“, Start, sobald sie erledigt sind. Zieht man die Karte in eine
  Spalte ohne Auslöser, wird ein noch wartender (`queued`) Lauf abgebrochen.
- **Kartenbewegung:** `claimed` → Rolle `running`; `needs_input`/`awaiting_approval` → `waiting`; Erfolg → `review`
  (`research`/`action` ohne PR → `done`); `failed`/`timed_out` → `blocked`; Abbruch lässt die Karte stehen.
- **Ohne Änderungen:** Hat ein Code-Lauf den Branch gegenüber seinem Ziel nicht verändert, wird nichts gepusht und
  der Runner setzt `result.no_changes: true`.
- **Limits:** Pause und Tagesbudget halten Läufe in `queued`; `max_parallel` (2) gesamt,
  `project.defaults.max_parallel_runs` (1), je Runner `limits.max_parallel`; je Karte 3 Läufe am Tag; je Lauf 60 min
  und 5 USD (`card.agent_config` überschreibt).
- **Verlorener Runner:** nach 90 s `failed` (`runner_lost`), einmal automatisch neu eingereiht.

## Für Server-Module (AP 2.4, 2.5)

`runService(app.ctx)` aus `apps/server/src/runs/service.ts`: `enqueue`, `get`, `openRun`, `cancel`, `rework`,
`events`, `subscribe`. Kartenbewegung: `followRun(ctx, cardId, runId, 'done' | 'pr_opened' | …)` aus
`runs/movement.ts`.

## Hinweise an einen arbeitenden Agenten

Kein Ausführer nimmt während des Laufs verlässlich Eingaben an. Ein Hinweis erreicht den Agenten deshalb immer mit einem Folgelauf, der die Sitzung fortsetzt. Lesen darf jedes Projektmitglied, senden und zurückziehen die Rollen Entwickler und Leitung.

- `after`: Die wartenden Hinweise der Karte starten nach dem erfolgreichen Ende zusammen **einen** Folgelauf, vor automatischer Nacharbeit und Prüfung. Nach Abbruch, Fehler oder Nutzungsgrenze starten sie nichts; sie gehen mit, sobald jemand den Lauf wiederholt, nachbessert oder die Karte neu startet, oder nach dem nächsten erfolgreichen Lauf. Automatische Wiederholungen nehmen sie nicht mit.
- `now`: Bei einem arbeitenden Lauf (`running`) werden Unterbrechen und Folgelauf in einer Transaktion gespeichert, der Runner erfährt danach davon. Vorher (`queued` bis `preparing`) gibt es nichts zu unterbrechen, der Hinweis wartet. Bei echten Ausführern hinterlässt das Unterbrechen einen offenen externen Vorgang. Sendet der angemeldete Besitzer (keine API-Tokens), gilt das zugleich als seine Prüfung genau dieses Vorgangs: Sobald der Runner das Ende des Laufs bestätigt, wird er als „ausgeführt“ abgeschlossen (Kartenereignis `external_resolved`, Audit `external.resolved`) und die Fortsetzung startet. Ohne Bestätigung, für alle anderen und bei anderen offenen Vorgängen wartet sie auf den Besitzer (`waiting_for_check`, `POST /api/cards/:id/resolve-external`).
- Folgeläufe zählen für das Tageslimit der Karte und brauchen freies Tagesbudget. Sonst bleibt der Hinweis mit `reason` (`runs.daily_limit`, `runs.budget_exhausted`, …) stehen, und ein laufender Agent wird nicht unterbrochen.
- Derselbe Text zweimal an denselben Lauf ist ein Hinweis. Je Karte warten höchstens 20 (`runs.too_many_hints`), je Hinweis höchstens 20000 Zeichen.
- `reason` eines wartenden Hinweises ist ein Fehlercode oder `hint_run_cancelled`, `hint_run_failed`, `hint_usage_limit`.
