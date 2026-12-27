# Sync-Abgleich-Motor: Pull und Zuordnung

Stand: Pakete SY-3a (Pull, Zuordnung, Board-Erkennung, Ausführung) und SY-3b (Push, Konfliktauflösung, Probelauf, Verdrahtung). Die Routen sind SY-4, Webhooks SY-5. Vertrag der Konnektoren: [Vertrag](vertrag.md). Code: `apps/server/src/sync/engine/`.

## Was der Motor tut

1. **Board-Erkennung** je Quelle (`listBoards`, seitenweise). Neue Boards bekommen einen Eintrag in `sync_boards` und werden nach dem Verhalten der Quelle behandelt: `propose` (Standard: nur vorschlagen), `auto_create` (Projekt mit den Standardspalten, **ohne** Auslöser, dazu ein Link mit Konfliktregel `runlane_leads`, Richtung `two_way`, wenn alle vorhandenen Links der Quelle `two_way` sind, sonst `import`, und einer Zuordnung aus dem Profil; ohne Profil aus den Spalten des Boards abgeleitet) oder `ignore`. Audit `sync.board_discovered` nennt nur IDs und das Verhalten, keine Namen. Eine abgeschnittene Liste (`truncated`) wird nie still als vollständig behandelt: Lauf-Zähler `truncated`, Fehlercode `truncated` an der Quelle.
2. **Pull** je Link (`pull`, seitenweise mit Cursor und `since`). Der Cursor wird je Seite gespeichert; ein unterbrochener Lauf macht an dieser Stelle weiter. `since` ist der Beginn des letzten vollständigen Laufs minus fünf Minuten (unveränderte Elemente werden an der Version erkannt und übersprungen).
3. **Zuordnung anwenden**: Status in Spalte oder Rolle, Felder in Titel, Text, Priorität, Labels, Typ oder freie Felder (Schlüssel-Wert an der Karte). Ein ungültiger Wert zählt als `invalid_value`, ein nicht zugeordneter Status als `unmapped_status`; beides ohne Inhalt im Protokoll.
4. **Karten schreiben** ausschließlich über `board/cards.ts` (`createCard`, `updateCard`, `moveCard`, `addComment`) unter dem Akteur `sync:<Link-ID>`.

## Regeln aus dem Plan (Abschnitt 3), wie sie hier gelten

- **Nichts startet von selbst.** Der Akteur `sync:*` startet nie einen Lauf (`runs/triggers.ts`, wie `ISSUE_SYNC_ACTOR`). Als Auslöser-Spalte gilt eine Spalte mit `trigger.on_enter = start_run`. Zeigt die Zuordnung auf eine solche Spalte und ist `allow_trigger_columns` nicht gesetzt, landet die Karte in der nächsten sicheren Spalte (erst davor, dann dahinter) und der Lauf zählt `trigger_replaced`. Mit Freigabe darf die Karte dort liegen (`trigger_allowed`), startet aber trotzdem nichts. Beim automatischen Anlegen von Projekten ist die Freigabe immer aus.
- **Keine stille Überschreibung.** Je Feld stehen zwei Hashes in `sync_items.base_hashes` (`e:<Feld>` extern, `l:<Feld>` lokal, jeweils der zuletzt abgeglichene Wert). Nur extern geändert: übernehmen. Nur lokal geändert: nichts tun, der Push sendet es (siehe unten). Beide geändert und verschieden: nach Konfliktregel (für den Standard `runlane_leads` gilt der eigene Abschnitt unten). `manual` legt einen Eintrag in `sync_conflicts` an (nur Hashes, nie Texte), die Karte bleibt unverändert, die externe Version gilt als noch nicht gesehen und wird beim nächsten Lauf erneut verglichen. `external_wins` übernimmt, `local_wins` behält lokal (die externe Seite gilt als bestätigt), `latest_wins` vergleicht `updatedAt` der externen Seite mit `updated_at` der Karte (bei Gleichstand gewinnt extern). Haben beide Seiten danach denselben Wert, wird ein offener Konflikt geschlossen.
- **Kein Echo.** Nach jedem Schreiben setzt der Motor die lokalen Basis-Hashes auf den Stand der Karte. Eigene Schreibungen (Akteur `sync:*`) gelten damit nie als lokale Änderung. Der Push gibt Änderungen dieses Akteurs nie weiter.
- **Löschen ist vorsichtig.** Meldet der Konnektor `deleted`, wird die Karte unter den anderen Regeln archiviert (Ereignisse `archived` und `sync_deleted`), nie gelöscht. Eine archivierte Karte holt der Abgleich nicht zurück.
- **Archiviertes bleibt weg, auch nach neuem Verknüpfen.** Wird ein Board derselben Quelle erneut mit dem Projekt verknüpft, ordnet der Motor die vorhandenen Karten (auch archivierte) über `source_id`, externes Board und externe ID wieder zu, statt neue anzulegen (Zähler `adopted`, `skipped_archived`).
- **Geschützte Felder** (`protected`, `writable`) betreffen nur das Schreiben nach außen (Push). Der Pull füllt die Karte unabhängig davon.
- **Fremde Texte.** Kommentare kommen als `system`-Kommentar mit Kopfzeile „(external, <Konnektor>)“, je externer Kommentar-ID einmal. Jede Karte trägt ihre Herkunft in `external_ref`: `provider: sync`, `type` (Konnektor), `id` (externe ID), `source_id`, `board_id`, `link_id`, `external_board_id` und, falls das Element ein Feld `url` mit einer http(s)-Adresse liefert, `url`. Gleiche externe IDs aus zwei Boards (oder Quellen) in einem Projekt kollidieren nie, weil der Abgleich je Link geführt wird (`sync_items` ist je Link eindeutig).

## Runlane führt (`runlane_leads`, Standard)

Die Karte gehört Runlane: Die Quelle ändert, verschiebt oder archiviert keine vorhandene Karte. Neue Elemente werden wie immer als Karten angelegt.

- **Hinweise.** Ändert die Quelle Titel, Text, Priorität, Labels, Art oder Status, entsteht ein offener Eintrag in `sync_conflicts` (nur Hashes). Er blockiert nichts. Der Stand gilt sofort als gesehen: Nach dem Verwerfen meldet er sich nicht erneut, eine weitere Änderung aktualisiert den offenen Hinweis, und sind beide Seiten gleich, schließt er sich.
- **Zusatzangaben** (`custom:*`) sind Herkunftsangaben: ohne lokale Änderung werden sie still aktualisiert, lokal geänderte bleiben, beides ohne Hinweis.
- **Verschwundenes Element:** ein Hinweis `deleted`, die Karte bleibt; an das Element wird nichts mehr gesendet. Taucht es wieder auf, schließt sich der Hinweis.
- **Rückweg.** Bei `two_way` gewinnt der Kartenwert: Haben beide Seiten ein schreibbares Feld geändert, wird er gesendet, ohne Hinweis. Ein offener Hinweis hält den Push nicht auf; wird sein Feld gesendet, schließt er sich.
- **Zurücklesen.** Der gerade gesendete Stand erzeugt keinen Hinweis, auch wenn die Quelle abgeleitete Werte anders liest oder die Änderung noch nicht zeigt (offener Pull Request).

## Ausführung

- Ein Lauf ist eine Zeile im Job-System (`jobs`, Typ `sync.run`) mit Lease; ein Lauf, der noch eine gültige Lease hat, blockiert einen zweiten für denselben Link (Ergebnis `busy`). Eine abgelaufene Lease (Absturz) wird verworfen.
- Höchstens `RUNLANE_SYNC_MAX_PARALLEL` Läufe gleichzeitig (Standard 2), je Link und je Quelle einer.
- Fälligkeit über `next_run_at` an Quelle (Board-Erkennung) und Link (Pull). Der Zeitplan der Quelle ist ein Cron-Ausdruck (Zeitzone aus der Instanzeinstellung) oder ein gespeicherter Cron-Zeitplan als JSON; ohne Zeitplan läuft nach Plan nichts von selbst (nur der erste Lauf eines automatisch angelegten Links); siehe aber [Sofort-Abgleich](#sofort-abgleich).
- Neustart: beim Start schließt `recover()` offene Läufe als `failed` (`interrupted`) und entfernt Job-Zeilen. Fälligkeit und Cursor liegen in der Datenbank, nichts geht verloren.
- Fehlerklassen: `rate_limited` setzt den nächsten Versuch auf `retryAfterMs` (mindestens eine Sekunde), `transient` wiederholt mit Backoff und Jitter (Basis 30 s, höchstens eine Stunde; nach zehn Fehlern in Folge gilt der Link als ausgefallen), `unauthorized`, `invalid_config`, `not_found` und `permanent` setzen Link oder Quelle auf `error` mit dem Fehlercode, schreiben `sync.run_failed` und `sync.link_failing` ins Audit-Log und senden einmal den festen Alarm `sync_failing` über die Benachrichtigungskanäle. Ein manueller Lauf eines Links im Zustand `error` setzt ihn bei Erfolg zurück auf `active`.

## Sofort-Abgleich

Der Zeitplan bleibt das Sicherheitsnetz. Daneben (`sync/engine/live.ts`):

- **Prüfen.** Alle `RUNLANE_SYNC_PROBE_SECONDS` (Standard 10, 5 bis 3600, `0` = aus) wird jede aktive Quelle, deren Konnektor `probe` kann, nach ihrem Stand gefragt (`git-files`: `git ls-remote` des Branches, ohne etwas zu holen). Je Quelle läuft nie mehr als eine Prüfung, Zeitlimit 30 Sekunden.
- **Auslösen.** Ein neuer Stand startet die Board-Erkennung und alle aktiven Links der Quelle. Was gerade nicht starten kann (Link läuft, `RUNLANE_SYNC_MAX_PARALLEL` erreicht, der Anbieter bittet zu warten), wird nachgeholt. Ein unveränderter Stand erzeugt keinen Lauf. Nach dem Serverstart wird jede Quelle einmal abgeglichen; neue oder wieder aktivierte Links laufen von selbst, auch ohne Zeitplan.
- **Fehler** einer Prüfung verlängern nur den Abstand (Backoff mit Jitter, höchstens zehn Minuten, `retryAfterMs` gilt); Quelle und Link behalten ihren Zustand.
- **Rückweg.** Ändert jemand in Runlane eine verknüpfte Karte eines `two_way`-Links (oder kommentiert sie), läuft der Link nach zwei Sekunden Ruhe (spätestens nach zehn), aber nur, wenn es wirklich etwas zu senden gibt. Änderungen durch den Abgleich selbst (`sync:*`) zählen nicht. Das gilt auch mit `0`.
- **Zugangsdaten** liest die Prüfung höchstens einmal je Stunde und Verbindung (neu nach jeder Änderung der Verbindung); der Audit-Eintrag `secret.used` mit Zweck `sync.probe` entsteht nur dann.
- **Ohne `probe`** (`git-issues`, Plugin-Konnektoren) gelten Zeitplan und Webhooks. Für `git-issues` gäbe es keinen billigen Stand je Quelle: die Issue-Listen sind je Repository, bedingte Anfragen nur bei GitHub, und bis zu 500 Repositories würden das Anfragelimit aufbrauchen; GitHub-[Webhooks](webhooks.md) wirken sofort.

## Betrieb

Variable und Kennzahlen: [Betrieb](../betrieb.md). Diagnose-Hinweise `sync_failing` (Quelle oder Link im Zustand `error`) und `sync_conflicts_open` (offene Konflikte) erscheinen in der Systemdiagnose. Grenzen: Ein Absturz zwischen dem Anlegen einer Karte und dem Speichern ihrer Zuordnung wird beim nächsten Lauf anhand von `external_ref` repariert (Suche im Projekt, nur in diesem Ausnahmefall).

## Push (nur Richtung `two_way`, Fähigkeit `push`)

Nach dem Pull eines `two_way`-Links erkennt der Motor lokale Änderungen und gibt sie an `connector.push` weiter (eigener Lauf der Art `push`, damit Fehler und Zähler getrennt sichtbar sind).

- **Erkennung.** Je Feld gilt: aktueller Kartenwert ≠ lokaler Basis-Hash (`l:<Feld>`) = lokale Änderung. Eigene Schreibungen des Motors (Akteur `sync:*`) stehen schon in der Basis und zählen nie (kein Echo, zwei Läufe hintereinander ändern nichts). Spalte → externer Status über die umgekehrte Zuordnung: nur ein Statuswert, den ein Pull wieder auf genau diese Spalte abbildet; sonst wird der Status nicht gesendet (Zähler `unmapped_status`).
- **Nur Erlaubtes.** Gesendet werden nur Felder, die `isFieldWritable` zulässt (Erlaubnisliste `writable`, `protected` gewinnt). Geschützte und nicht schreibbare Felder gehen nie raus, auch nicht, wenn die Zuordnung sie doppelt nennt.
- **Eine Änderung je Element** mit Idempotenzschlüssel aus Link, Element, Feldern, deren Basis-Hash und aktuellem Hash; dieselbe lokale Änderung hat immer denselben Schlüssel, ein Wiederholen wendet sie nie doppelt an. Basis-Version ist die zuletzt gesehene externe Version.
- **Ausgangswarteschlange** `sync_outbox` (Teil der Migration `0007`, eine offene Zeile je Element, keine Werte, nur Felder, Schlüssel, Versuche, nächster Versuch, Fehlercode): neustartsicher. Ergebnis je Änderung: `applied` setzt Basis und Version nach; `conflict` (die externe Seite hat sich inzwischen geändert) lässt die Zeile stehen, der Lauf liest das Board erneut und wendet die Konfliktregel an, danach wird einmal erneut gesendet (Zähler `repulled`, `push_conflict`); `rejected` ist endgültig (Zeile `rejected`, fester Code `push_rejected_<Code>`, Lauf `failed` mit `error_code = push_rejected`, keine Wiederholung; erst eine neue lokale Änderung erzeugt einen neuen Schlüssel).
- **Wiederholung.** `transient` und `rate_limited` des ganzen Aufrufs zählen einen Versuch je Änderung, Backoff wie beim Pull (`backoffMs`, Basis 30 s, höchstens eine Stunde; `rate_limited` wartet `retryAfterMs`). Nach `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS` Versuchen (Standard 5) wird die Zeile `dead` (Dead-Letter), Audit `sync.push_dead` (nur IDs und Code), Alarm `sync_failing`, Diagnosehinweis `sync_failing`, Kennzahl `runlane_sync_push_dead`. Ein manueller Lauf („Jetzt abgleichen“) gibt toten Änderungen einen neuen Start. Andere Fehlerklassen des Aufrufs (`unauthorized`, `permanent`, …) beenden den Lauf wie beim Pull und setzen den Link auf `error`.
- **Konflikte bei offenen Einträgen:** Außer unter `runlane_leads` wird ein Element mit offenem Konflikt nicht gesendet, bis ein Mensch entschieden hat (`skipped_conflict`).
- **Kommentare** (`addComment`) nur mit Fähigkeit `comments`: Kommentare von Personen (Akteur `user:*`, Art `comment`), die nach dem Verknüpfen der Karte geschrieben wurden, je Kommentar einmal. `system`-Kommentare (Agenten, importierte Fremdtexte) gehen nie nach außen.
- **Löschen.** Eine lokal archivierte Karte wird nur weitergegeben (`op: delete`), wenn der Konnektor `delete` kann **und** die Zuordnung `propagate_delete: true` setzt (Standard: aus). Eine wegen externen Löschens archivierte Karte wird nie zurückgemeldet.
- **Kennzahl** `runlane_sync_push_total{connector,result}` mit `result` = `applied`, `conflict`, `rejected`, `retry`, `dead`.

## Konflikte

Regeln (je Link): `runlane_leads` (Standard, siehe oben), `manual` (Eintrag in `sync_conflicts`, nur Hashes, nie Texte; die Karte bleibt, es wird nichts überschrieben), `external_wins`, `local_wins` (lokaler Wert bleibt und wird gesendet), `latest_wins` (`updatedAt` extern gegen `updated_at` der Karte, Gleichstand: extern). Konflikte entstehen im Pull (beide Seiten haben dasselbe Feld verschieden geändert) und über das Ergebnis `conflict` des Push, das einen erneuten Pull auslöst.

**Auflösen** (`resolveConflict`, die Route schreibt das Audit): Der Motor liest die Karte und das externe Element neu (Pull des Boards, der Vertrag kennt keinen Einzelabruf; für große Boards kann das dauern) und setzt die Wahl um. `external`: Wert in die Karte schreiben (als `sync:<Link>`, Ereignis `sync_conflict_resolved` mit der Person als Akteur). `local`: der externe Stand gilt als gesehen; bei `two_way` und schreibbarem Feld wird der lokale Wert sofort gesendet, danach sind beide Seiten gleich; bei einem `import`-Link oder nicht schreibbarem Feld bleibt der lokale Wert nur lokal. Konflikt wird `resolved`. Nicht lösbar (Karte archiviert, Element extern weg oder inzwischen wieder geändert) ergibt `409 sync.cannot_resolve`, der Konflikt bleibt offen. Läuft gerade ein Lauf des Links, `409 sync.busy`.

## Probelauf

`previewLink(linkId, {limit})` liest das Board wie ein Pull (ohne den Cursor zu speichern, bis zu 100 Seiten, sonst `truncated`) und berechnet die geplanten Änderungen rein lesend: `create`, `update`, `archive`, `conflict` (Feldnamen, keine Werte) und `push` (lokale Änderungen, die ein Lauf senden würde). Höchstens `limit` Einträge (die Route: 200), Titel auf 200 Zeichen gekürzt, `total` zählt alle. Es wird nichts geschrieben (Karten, Elemente, Läufe, Konflikte, Warteschlange und Ereignisse bleiben unverändert, getestet). Die Entscheidung je Feld entspricht der des Pull (`preview.ts`).

## Verdrahtung

`modules/sync-engine.ts` meldet das Konnektor-Verzeichnis (SY-9, `sync/registry.ts`) beim Motor an und setzt `ctx.sync` (`sync/services.ts`: `runNow` → Lauf im Hintergrund, antwortet sobald der Lauf angelegt ist; `discover`, `previewLink`, `resolveConflict`; Verzeichnis mit `list`, `get`, `profile`). Damit antworten die Routen aus SY-4 nicht mehr mit 503. Zuordnungsprofile (`sync/profiles.ts`) liefern die eingebauten Konnektoren (`git-issues`, `git-files` mit `personal-cockpit`); `registerSyncProfile` ist für Tests und Test-Konnektoren. Für den Test registriert man einen Fake als eingebauten Konnektor (`syncRegistry(ctx).registerBuiltin(...)`).
