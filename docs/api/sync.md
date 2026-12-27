# Sync mit anderen Systemen

Boards anderer Systeme (Quellen) in Projekte spiegeln. Eine **Quelle** hat einen Konnektor, eine Konfiguration und eine Zugangsverbindung; sie liefert mehrere **Boards**. Ein **Link** verbindet ein Board mit einem Projekt (ein Projekt kann Links zu mehreren Boards aus mehreren Quellen haben). Vertrag der Konnektoren: [docs/sync/vertrag.md](../sync/vertrag.md).

Alle Pfade gelten auch mit Präfix `/api/v1` (empfohlen); `/api/...` ist ein veralteter Alias, siehe [README](README.md). Genaue Felder: [`openapi.json`](openapi.json). Fehlerformat: [README](README.md#fehlerformat).

Zugangsdaten stehen nie in Antworten: eine Quelle nennt ihre Verbindung nur über `connection_id`. Das Audit-Log enthält nur IDs, Zähler und Feldnamen, keine Titel oder Texte.

## Konnektoren und Quellen

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/sync/connectors` | jedes angemeldete Konto | Konnektoren: `name`, `version`, `title`, `capabilities`, `config_schema` (JSON Schema der Konfiguration, für Formulare), `profiles` (Namen der gespeicherten Zuordnungs-Profile, als `profile` beim Verknüpfen nutzbar) |
| `GET /api/sync/sources` | Besitzer (Sitzung) | Quellen auflisten |
| `POST /api/sync/sources` | Besitzer (Sitzung) | Quelle anlegen: `connector`, `name`, `config`, `connection_id?`, `schedule?` (Cron, 5 Felder), `new_boards?` (`propose` Standard, `auto_create`, `ignore`) |
| `GET /api/sync/sources/:id` | Besitzer (Sitzung) | Eine Quelle |
| `PATCH /api/sync/sources/:id` | Besitzer (Sitzung) | `name`, `config`, `connection_id`, `schedule`, `new_boards`, `status` (`active`/`paused`) ändern |
| `DELETE /api/sync/sources/:id` | Besitzer (Sitzung) | Quelle samt Boards, Links, Läufen und Konflikten löschen; Karten bleiben |

Die Konfiguration wird gegen das Schema des Konnektors geprüft (unbekannte Felder werden abgelehnt). Die Verbindung muss existieren, darf nicht fehlerhaft sein und ihre Schlüsselreichweite (`use_for_runs`, siehe [Reichweite von Schlüsseln](../enterprise.md#reichweite-von-schlüsseln)) darf `none` nicht sein; bei „Nur für diese Projekte“ muss jedes Projekt, das aus der Quelle synchronisiert, in der Liste stehen (geprüft beim Anlegen eines Links und beim Wechsel der Verbindung).

## Boards einer Quelle

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/sync/sources/:id/boards` | Besitzer (Sitzung) | Erkannte Boards mit Zustand (`linked`, `proposed`, `ignored`) und ihren Links; Query `state`, `limit` (1 bis 200, Standard 50), `cursor`; Antwort mit `next_cursor` |
| `POST /api/sync/sources/:id/discover` | Besitzer (Sitzung) | Board-Erkennung jetzt starten, Antwort 202 mit `run_id` |
| `POST /api/sync/sources/:id/boards/link` | Besitzer (Sitzung) | Mehrere Boards auf einmal verknüpfen (siehe unten); `locale` für die Spalten neuer Projekte |
| `POST /api/sync/sources/:id/boards/:board/ignore` | Besitzer (Sitzung) | Vorgeschlagenes Board ignorieren (nicht möglich, solange es verknüpft ist, 409) |

`:board` und `board_id` sind die ID der Board-Zeile aus der Liste, nicht die externe Board-ID.

### Mehrere Boards verknüpfen

```
POST /api/v1/sync/sources/<quelle>/boards/link
{ "boards": [
  { "board_id": "<id>", "project_id": "<projekt-id-oder-kürzel>", "direction": "two_way", "conflict_rule": "latest_wins" },
  { "board_id": "<id>", "create": { "name": "Neues Projekt", "slug": "neu" }, "profile": "standard" }
] }
```

Je Eintrag genau eines von `project_id` (bestehendes Projekt) und `create` (neues Projekt mit den Standardspalten), höchstens ein Wert von `profile` (gespeicherte Zuordnung des Konnektors) und `mapping` (eigene Zuordnung), dazu `direction` (`import`, `two_way`; ohne Angabe `two_way`, wenn der Konnektor schreiben kann und die Zuordnung schreibbare Felder hat, sonst `import`) und `conflict_rule` (`runlane_leads` Standard, `manual`, `external_wins`, `local_wins`, `latest_wins`). Höchstens 50 Einträge. Die Anfrage ist transaktional: alles wird geprüft, dann in einer Transaktion geschrieben; ein Fehler legt nichts an. Antwort 201 mit `links[]` (`link`, `project: { id, slug, created }`). Audit `sync.link_created` je Eintrag, `project.created` je neuem Projekt.

## Links eines Projekts

`:id` ist die ID oder das Kürzel des Projekts, `:link` die ID des Links.

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/projects/:id/sync-links` | Mitglied (jede Rolle) | Links des Projekts mit Quelle, Board, Zuordnung, Status und Zahl offener Konflikte |
| `GET /api/projects/:id/sync-links/:link` | Mitglied (jede Rolle) | Ein Link |
| `POST /api/projects/:id/sync-links` | Leitung, Besitzer | Board verknüpfen: `board_id`, `direction?`, `profile?` oder `mapping?`, `conflict_rule?` |
| `PATCH /api/projects/:id/sync-links/:link` | Leitung, Besitzer | `direction`, `mapping`, `conflict_rule`, `status` (`active`/`paused`) ändern |
| `DELETE /api/projects/:id/sync-links/:link` | Leitung, Besitzer | Link entfernen; die Karten bleiben |
| `POST /api/projects/:id/sync-links/:link/preview` | Leitung, Besitzer | Probelauf: geplante Änderungen (`create`, `update`, `archive`, `conflict`, `push`) ohne zu schreiben; höchstens 200 Einträge, Titel auf 200 Zeichen gekürzt, `total` und `truncated` |
| `POST /api/projects/:id/sync-links/:link/run` | Leitung, Besitzer | Jetzt ausführen, Antwort 202 mit `run_id`; ein pausierter Link ergibt 409 `sync.link_paused` |
| `GET /api/projects/:id/sync-links/:link/runs` | Mitglied (jede Rolle) | Letzte Läufe, neueste zuerst (`limit`, `cursor`, `next_cursor`); nur Zähler und Codes |

**Auslöser-Spalten:** Eine Zuordnung darf nicht auf Spalten mit Auslöser zielen (400 `sync.trigger_column_forbidden`). `mapping.allow_trigger_columns: true` darf nur der angemeldete Besitzer setzen (sonst 403 `sync.owner_required`); der Vorgang steht als `sync.trigger_columns_allowed` im Audit-Log. Spalten per `column_id` müssen zum Projekt gehören (400 `sync.unknown_column`).

## Konflikte

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/projects/:id/sync-conflicts` | Leitung, Besitzer | Offene Konflikte des Projekts (`limit`, `cursor`, `next_cursor`): ID, Link, Karte, externe ID, Feldname; keine Werte |
| `GET /api/projects/:id/sync-conflicts/:conflict/values` | Leitung, Besitzer | Beide aktuellen Werte frisch gelesen (Datenbank speichert nur Hashes): `{"values": {"field", "local", "external", "external_error"}}`. Werte sind Text, auf 2000 Zeichen gekürzt (Spaltenname bei `status`). `external` ist `null`, wenn das externe System nicht lesbar ist (`external_error: "unreadable"`) oder das Element fehlt (`"missing"`). Schreibt nichts; 30 Aufrufe je Minute |
| `POST /api/projects/:id/sync-conflicts/:conflict/resolve` | Leitung, Besitzer | Auflösen mit `{ "choice": "external" }` oder `{ "choice": "local" }`; Audit `sync.conflict_resolved` (Feldname und Wahl, keine Werte) |

## Hinweise an einer Karte

Unter der Regel `runlane_leads` (Standard) ändert die Quelle keine vorhandene Karte; jede Abweichung steht als offener Hinweis an der Karte. Die Routen zeigen auch offene Konflikte anderer Regeln.

| Route | Rolle | Zweck |
|---|---|---|
| `GET /api/projects/:id/sync-hints` | Leitung, Besitzer | `{"cards": [{"card_id", "hints", "unsent"}]}`: je Karte mit offenen Hinweisen oder nicht gemeldeten Feldern deren Anzahl. Nur Datenbank, kein externer Aufruf |
| `GET /api/projects/:id/sync-hints/:card` | Leitung, Besitzer | `{"hints": [{"id", "field", "local", "external", "external_error", "local_changed", "seen"}], "unsent": [{"field", "reason", "url", "link_id"}], "source": {"id", "name"} \| null}`; `field` ist `title`, `text`, `status`, `priority`, `labels`, `type`, `deleted` oder `custom:<Name>`. Werte als Text wie bei Konflikten, je Element ein externer Abruf; bei `deleted` sind `local` und `external` `null`. `local_changed`: das Kartenfeld wurde seit dem letzten Stand in Runlane geändert. `reason` ist `unknown_status` (die Quelle kennt keinen Status für die Spalte), `rejected` (abgelehnt), `waiting_review` (wartet im Pull Request, `url`), `review_rejected` (ohne Merge geschlossen) `unreachable` (noch nicht zugestellt), `gone` (das Element gibt es in der Quelle nicht mehr) oder `import_only` (der Link liest nur, könnte das Feld aber zurückschreiben; zählt nicht in der Übersicht) oder `pending` (der Link darf es seit Kurzem senden, der Lauf steht an). Links mit `direction: import` nennen dazu `unreported_cards`: so viele Karten würden beim Umstellen auf `two_way` gesendet. Ändert sich per PATCH `direction`, `mapping` oder `status` eines Links bzw. `config`, `connection_id` oder `status` seiner Quelle, läuft der Rückweg sofort, auch ohne Zeitplan. `seen` ist ein undurchsichtiger Stempel der gezeigten Werte beider Seiten. Das Abrufen schreibt nichts. 120 Aufrufe je Minute |
| `POST /api/projects/:id/sync-hints/:card/resolve` | Leitung, Besitzer | `{"choice": "external" \| "local", "hints": [{"id", "seen"}]}` (1 bis 100), Antwort `{"resolved": n}`. `external` übernimmt die Werte (bei `deleted`: Karte archivieren); es startet kein Lauf, ein wartender Start wird zurückgenommen. Zeigt die Karte oder die Quelle inzwischen etwas anderes als beim Abrufen (`seen`): 409 `sync.hint_stale`, nichts geändert, bei beiden Wahlen. `local` schließt den Hinweis; hat die Karte einen eigenen Wert, wird er danach gesendet. Unbekannte, fremde oder schon gelöste IDs: 409 `sync.conflict_resolved`, nichts geändert. Audit `sync.hints_resolved` (Wahl und Anzahl) |

## Live-Ereignis

Während eines Laufs oder Auflösens eines Links veröffentlicht der Server über `GET /api/events` das Ereignis `sync.link` mit `project_id` und `data: {"link_id", "state": "running" | "idle"}` (beim Start und am Ende). Kein Inhalt; der Filter nach Projektrechten ist derselbe wie bei Karten-Ereignissen. Die Oberfläche lädt daraufhin Status, Läufe und Konflikte neu.

## Webhook-Eingang

| Route (auch unter `/api/v1`) | Klasse | Wirkung |
|---|---|---|
| `POST /api/sync/hooks/:link` | öffentlich (Signatur) | Prüft die Signatur über den Konnektor; plant nur einen Pull dieses Links. Antwort `202 {"accepted": true}` |
| `POST /api/projects/:id/sync-links/:link/webhook-secret` | `manage` | Erzeugt oder erneuert das Geheimnis, Antwort `201 {"url", "secret"}` (das Geheimnis steht nur hier) |
| `DELETE /api/projects/:id/sync-links/:link/webhook-secret` | `manage` | Schaltet den Webhook des Links ab (`204`) |

Unbekannter Link, abgeschalteter Webhook, pausierter Link, Konnektor ohne Fähigkeit `webhook` und falsche Signatur
antworten gleich mit `404 common.not_found`. Body höchstens 1 MiB. Einzelheiten: [Webhooks](../sync/webhooks.md).

## Fehlercodes

`auth.required` (401), `auth.forbidden` (403), `common.not_found` (404), `common.validation` (400, `details` nennt die Felder). Bereichsfehler `sync.*`:

| Code | Status | Bedeutung |
|---|---|---|
| `sync.unavailable` | 503 | Motor oder Konnektor-Verzeichnis nicht angebunden (die App verdrahtet beide selbst; nur ein ausgebauter `ctx.sync` führt hierher) |
| `sync.busy` | 409 | Für den Link läuft gerade ein Lauf (Lauf starten oder Konflikt lösen) |
| `sync.cannot_resolve` | 409 | Konflikt nicht lösbar: Karte archiviert, Element extern weg oder inzwischen wieder geändert; der Konflikt bleibt offen |
| `sync.preview_failed` | 502/503 | Der Probelauf konnte das externe System nicht lesen |
| `sync.unknown_connector` | 400 | Konnektor gibt es nicht |
| `sync.invalid_config` | 400 | Konfiguration passt nicht zum Schema (`details`: Pfad, Meldung) |
| `sync.invalid_schedule` | 400 | Zeitplan ungültig |
| `sync.connection_not_found` | 400 | Verbindung gibt es nicht |
| `sync.connection_unusable` | 400 | Verbindung fehlerhaft oder für das Projekt nicht freigegeben |
| `sync.unknown_profile` | 400 | Profil des Konnektors gibt es nicht |
| `sync.unknown_column` | 400 | Spalte der Zuordnung gehört nicht zum Projekt |
| `sync.trigger_column_forbidden` | 400 | Zuordnung zielt auf Spalte mit Auslöser ohne Freigabe |
| `sync.duplicate_board` | 400 | Board doppelt im Stapel |
| `sync.owner_required` | 403 | Nur der Besitzer darf Auslöser-Spalten freigeben |
| `sync.source_not_found`, `sync.board_not_found`, `sync.link_not_found`, `sync.conflict_not_found`, `sync.project_not_found` | 404 | Objekt gibt es nicht (oder gehört zu einer anderen Quelle bzw. einem anderen Projekt) |
| `sync.link_exists` | 409 | Board ist mit dem Projekt schon verknüpft |
| `sync.board_linked` | 409 | Verknüpftes Board kann nicht ignoriert werden |
| `sync.link_paused` | 409 | Pausierter Link läuft nicht |
| `sync.link_held` | 409 | `git-issues`-Link wartet auf die Umstellung (`RUNLANE_ISSUE_SYNC_ENGINE=0`), der bisherige Dienst gleicht das Repository ab |
| `sync.webhook_unsupported` | 409 | Konnektor hat die Fähigkeit `webhook` nicht |
| `sync.conflict_resolved` | 409 | Konflikt ist schon gelöst |
| `board.slug_taken` | 409 | Kürzel des neuen Projekts ist vergeben |

```
curl -X POST -H "Authorization: Bearer rl_beispiel" https://run.example.org/api/v1/projects/demo/sync-links/01JF0000000000000000000003/run
```

(Ein Token ohne Projektbindung darf Links ändern und ausführen; Quellen und das Freigeben von Auslöser-Spalten nur der Besitzer in der Sitzung.)
