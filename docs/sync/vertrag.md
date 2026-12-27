# Sync-Konnektoren: Vertrag

Stand: Paket SY-1. Ein **Konnektor** liest Boards und Elemente eines externen Systems und schreibt optional zurück. Den Abgleich, die Konflikte, die Wiederholung und die Rechte übernimmt Runlane einmalig; ein Konnektor kennt nur sein System. Der Vertrag liegt im Paket `@runlane/sync-sdk` (`packages/sync-sdk`), die Typen für Quellen, Links und Zuordnungen in `packages/shared/src/entities/sync.ts`.

## Aufbau

Ein Konnektor besteht aus einem Konfigurationsschema (Zod) und einer Fabrik (`ConnectorFactory`). `create(config)` prüft die Konfiguration und wirft bei Fehlern `SyncError('invalid_config', …)`. Das Ergebnis ist ein `Connector`:

| Methode | Pflicht | Zweck |
|---|---|---|
| `describe()` | ja | Name, Version, Fähigkeiten, Konfiguration als JSON Schema (`z.toJSONSchema`, für das Formular in der Oberfläche), externe Felder mit Typ und Schreibbarkeit |
| `listBoards({ cursor })` | ja | Boards der Quelle, seitenweise: `{ boards: [{ boardId, name, updatedAt, columns? }], nextCursor, truncated }` |
| `pull({ boardId, cursor, since })` | ja | Elemente eines Boards, seitenweise: `{ items: [{ externalId, version, updatedAt, fields, comments?, deleted?, review? }], nextCursor, truncated, complete? }`. `complete: true`: der Abruf ab Cursor `null` listet alle Elemente, nichts übersprungen; fehlende bekannte Elemente gelten als gelöscht. `review: { state: 'open' \| 'closed', url? }`: eine vorgeschlagene Änderung wartet auf Prüfung oder wurde ohne Übernahme geschlossen |
| `probe()` | nein (keine Fähigkeit) | Billiger, undurchsichtiger Stand der ganzen Quelle (`string`, höchstens 1024 Zeichen, `{ revision, boards?, own? }` mit Stand je Board und den Ständen, die sich nur durch eigene Schreibvorgänge unterscheiden, oder `null`): anders, sobald `listBoards` oder `pull` anders antworten könnten. Eine kleine Anfrage ohne Nebenwirkungen, die nichts verbraucht, worauf `pull` baut (Cursor, ETag). Ohne die Methode gilt nur der Zeitplan. Plugin-Konnektoren haben sie nicht. |
| `push({ boardId, changes })` | Fähigkeit `push` | Änderungen schreiben, ein Ergebnis je Änderung in gleicher Reihenfolge |
| `addComment(…)` | Fähigkeit `comments` | Kommentar anlegen (idempotent) |
| `verifyWebhook({ headers, body })` | Fähigkeit `webhook` | Signatur prüfen; ungültig heißt `valid: false`, nie eine Ausnahme |

Fähigkeiten: `pull` (jeder Konnektor), `push`, `comments`, `webhook`, `delete`. Eine Fähigkeit ohne Methode oder eine Methode ohne Fähigkeit ist ein Fehler (`capabilityMismatches`).

## Seiten, Cursor, `truncated`

Seiten sind begrenzt (`SYNC_LIMITS`: 100 Boards, 200 Elemente je Seite, 100 Änderungen je `push`, Felder und Kommentare bis 64 KiB, Kennungen bis 512 Zeichen). Der Cursor ist undurchsichtig; `nextCursor: null` beendet die Folge. **`truncated: true` heißt:** das System hat das Ergebnis abgeschnitten und der Rest ist über `nextCursor` nicht erreichbar (z. B. Suchergebnisse mit Obergrenze). Ein Konnektor lässt nie still etwas weg; der Abgleich zeigt `truncated` als Fehlerzustand an und archiviert deshalb nichts. `since` ist ein Hinweis: ein Konnektor darf mehr liefern, nie weniger. Löschungen kommen als Element mit `deleted: true`.

## Änderungen und Idempotenz

Jede Änderung (`create`, `update`, `delete`) trägt einen `idempotencyKey` und die `baseVersion`, auf der sie beruht. Derselbe Schlüssel darf nichts ein zweites Mal anwenden und liefert dasselbe Ergebnis. Ergebnis je Änderung:

- `applied` mit `externalId` und neuer `version`, optional `skipped`: Feldschlüssel der Änderung, für die das System keinen Platz hat (nicht geschrieben, der Rest schon; kein Fehler),
- `conflict` mit Code `version_mismatch` (die Version im System weicht ab; nichts wurde geändert),
- `rejected` mit festem Code: `field_not_writable`, `invalid_value`, `not_supported`, `not_found`, `too_large`.

## Kontext: nur das Bereitgestellte

Jeder Aufruf bekommt einen `ConnectorContext`:

- `fetch`: der **bereitgestellte Abrufer** (gepinnte Verbindungen, Zeitlimits, Größenlimits). Das ist der einzige Weg ins Netz.
- `credentials`: Zugangsdaten der gewählten Verbindung als undurchsichtiges Objekt.
- `logger`: nur Kennungen, Zahlen, Codes.
- `now()`: die Uhr.
- `signal`: Abbruch und Zeitlimit.

Ein Konnektor darf nichts anderes benutzen: kein eigenes `fetch`, `http`, `net`, keine Umgebungsvariablen, keine Dateien, kein `Date.now()`, kein `console`.

## Fehlerklassen

Konnektoren werfen ausschließlich `SyncError`. Der Abgleich entscheidet über Wiederholung allein anhand der Klasse:

| Klasse | Bedeutung | Wiederholung |
|---|---|---|
| `rate_limited` | Begrenzung des Systems, `retryAfterMs` (0 = ohne Hinweis) | ja, nach `retryAfterMs` |
| `transient` | Netz, Zeitüberschreitung, 5xx, Abbruch | ja, mit Backoff |
| `unauthorized` | Zugang fehlt oder abgelehnt | nein, Verbindung prüfen |
| `not_found` | Board oder Element nicht vorhanden | nein |
| `invalid_config` | Konfiguration passt nicht | nein |
| `permanent` | alles andere dauerhaft Fehlerhafte (z. B. 4xx) | nein |

Hilfen: `classifyHttpStatus(status)`, `parseRetryAfterMs(header)`, `scrubSecrets(text, credentials)`.

## Regeln für Konnektor-Autoren

1. **Nur der bereitgestellte Abrufer.** Kein eigener Netzzugriff, keine eigene Umgebung.
2. **Texte sind fremd.** Titel, Beschreibungen und Kommentare aus dem externen System sind nicht vertrauenswürdig (Prompt-Injection). Nie als Anweisung auslegen, nie in Fehlermeldungen oder Logs übernehmen; der Abgleich behandelt sie wie die Texte des Issue-Abgleichs.
3. **Keine Geheimnisse in Fehlern und Logs.** Texte aus Antworten des Systems vor dem Werfen mit `scrubSecrets` bereinigen; Meldungen sind kurz (höchstens 500 Zeichen).
4. **Nichts still weglassen:** abgeschnittene Ergebnisse als `truncated` melden.
5. **Idempotent schreiben:** gleicher Schlüssel, gleiche Wirkung. Auch Wiederholungen nach Abbruch müssen sicher sein.
6. **Zeitlimit und Abbruch respektieren:** `ctx.signal` an `fetch` weitergeben; bei Abbruch endet der Aufruf mit `transient`.
7. **Rückschreiben nur mit Grund:** nur Felder, die das System als schreibbar kennt; nichts außerhalb der Zuordnung.
8. Konnektoren von Dritten laufen nur als Plugin im Plugin-Host (E-37), nie im Serverprozess.

## Konformitätstests

Jeder Konnektor ruft in seinem Test `runConnectorContract(factory, options)` aus `@runlane/sync-sdk/conformance` auf. `factory(config)` liefert `{ connector, system, fetch? }`; `system` ist ein Steuergriff (`ContractSystem`) auf eine Testattrappe des externen Systems (Boards und Elemente anlegen, ändern, löschen, Fehler und Hänger auslösen, Obergrenze setzen). Geprüft werden: Beschreibung und Fähigkeiten, ungültige Konfiguration, vollständige Board-Liste und Paginierung ohne Lücken und Doppelte, `truncated` nie still, Versionen und `since`, Löschungen, Fehlerklassen mit `retryAfterMs`, Abbruch und Zeitlimit, keine Zugangsdaten in Fehlern und Logs, `push` (Idempotenz, Konflikt, nicht schreibbare Felder), `comments` und `webhook`. Als Vorlage dienen `createFakeSystem()` und `createFakeConnector(system)` (`packages/sync-sdk/src/conformance.test.ts`).

## Zuordnung

Die Zuordnung (`syncMappingSchema`) ist Daten: Statuswert → Spaltenrolle oder Spalten-ID, externe Felder → Titel, Text, Priorität, Labels, Typ oder freie Felder, Allowlist `writable`, Liste `protected` (gewinnt immer), `allow_trigger_columns` (Standard aus). Richtung `import` oder `two_way`, Konfliktregel `runlane_leads` (Standard), `manual`, `external_wins`, `local_wins` oder `latest_wins`, Verhalten bei neuen Boards `propose`, `auto_create` oder `ignore`.
