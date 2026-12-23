# Personal Cockpit als Sync-Quelle

Stand: Paket SY-8. Die Boards des Personal Cockpit (`board/projects/<slug>.json`) werden wie jede andere Quelle über den Konnektor [git-files](git-files.md) verbunden: mit der Voreinstellung `personal-cockpit` für die Quelle und dem Profil `personal-cockpit` für die Zuordnung. Es gibt keinen Sonderweg im Server mehr; der frühere Import über hochgeladene Dateien ist ein veralteter Alias (siehe unten). Alle Beispiele enthalten erfundene Daten.

## Einrichtung

1. Eine Verbindung vom Typ GitHub, Gitea oder GitLab (Zugriffstoken mit Lesezugriff, für Rückschreiben mit Schreibzugriff auf Inhalte und Pull Requests) anlegen.
2. Quelle anlegen (Einstellungen, „Quellen“, oder `POST /api/sync/sources`) mit Konnektor `git-files`:

```json
{
  "repository": { "provider": "github", "owner": "beispiel", "name": "cockpit" },
  "preset": "personal-cockpit"
}
```

Die Voreinstellung setzt Pfadmuster `board/projects/*.json`, Board-Name aus `title`, Spalten aus `columns`, Karten aus `cards`, die Felder (`priority`, `type`, `wer`, `check`, `attention`, `wann`, `updated`, `evidence`, `source`), die Reihenfolge der Boards aus `board/overview.json` (Liste `projects`, Schlüssel `slug` = Dateiname ohne Endung) und den Verlauf `board/log.json`. Eigene Werte in der Quelle haben Vorrang, nur `protected` wird immer um `wer` ergänzt.

3. Boards erkennen lassen. Die Boards erscheinen in der Reihenfolge von `overview.json`. Mehrere oder alle auswählen und „Als neue Projekte verbinden“ (`POST /api/sync/sources/:id/boards/link`) mit `"profile": "personal-cockpit"`; jedes Board wird ein eigenes Projekt. Mit `new_boards: auto_create` an der Quelle entstehen Projekte und Links für neue Board-Dateien automatisch mit demselben Profil.

Es sind beliebig viele solcher Quellen möglich (zum Beispiel mehrere Cockpits oder Repositories).

## Zuordnung

| Cockpit | Runlane |
|---|---|
| Gruppe mit Titel „Erledigt…“ | Spalte mit Rolle `done` |
| Gruppe „Entscheidung…“ / „Wartet auf dich“, oder `wer` ist eine Person (Vorname, optional „kurz“) | Rolle `waiting`, Kartentyp `action` für Personen |
| Karte mit `wann` | Rolle `backlog` |
| alle anderen | Rolle `todo` |
| `title`, `priority` (`hoch`/`mittel`/`niedrig`) | Titel, Priorität |
| `type`, `check` | Labels (zusätzlich `cockpit`) |
| `evidence`, `source`, übrige Felder | Kartentext (nur lesend), `evidence`/`source`/`wer`/`check`/`attention`/`wann`/`updated` auch als freie Felder |

Das sind dieselben Regeln wie beim früheren Import (der Vergleichstest `cockpit-upload.test.ts` prüft, dass beide dieselben Karten ergeben). Karten landen nie in Spalten, die Läufe starten; es startet nichts von selbst. Wird eine Karte aus der Datei entfernt, wird sie in Runlane archiviert, nie gelöscht.

## Richtung und Rückschreiben

Standard ist `import`: nichts wird zurückgeschrieben. Bei `two_way` darf nur Folgendes geschrieben werden (der Konnektor lehnt alles andere mit `field_not_writable` ab, auch wenn eine Zuordnung es erlauben würde):

- die Spalte (über das abgeleitete Feld `role`: Runlane wählt die erste Gruppe der Karte, deren Titel zur Rolle passt),
- ein Rückverweis-Feld `runlane_card` (wird geschrieben, wenn die Karte das freie Feld `runlane_card` trägt; Runlane setzt es nicht von selbst).

`wer` wird nie geschrieben. Es sagt, wer an einer Karte arbeitet, und gehört dem Cockpit. Weil `wer` auch die Rolle einer Karte mitbestimmt (Personen = wartet auf dich), kann eine Karte nach einem Spaltenwechsel in Runlane beim nächsten Lesen in ihrer Rolle bleiben; die Konfliktregel `manual` zeigt das als Konflikt.

Geschrieben wird standardmäßig über einen Pull-Request-Zweig `runlane/sync/<board>-…`; in den PR gehört auch ein Eintrag in `board/log.json` (`kind: "Sync"`, `by: "runlane"`, nur Zahl der Karten und Feldnamen, keine Titel; höchstens 300 Einträge, neueste zuerst), im selben Commit. Hinweis: Werden mehrere PRs verschiedener Boards nacheinander gemergt, kann `board/log.json` einen Merge-Konflikt haben; beide Einträge behalten. Eine Log-Datei, die kein Verlauf ist, wird nie überschrieben (die Änderung am Board geht trotzdem durch). Mit `"writeMode": "direct"` geht der Commit ohne PR auf den Zweig, nie per Force-Push.

## Alter Import über Dateien

`POST /api/cockpit-import/preview` und `POST /api/cockpit-import` bleiben mit gleicher Antwort erhalten (Plugin „Personal Cockpit“ muss aktiv sein), antworten aber mit den Headern `Deprecation: true` und `Link: </api/sync/connectors>; rel="successor-version"`. Intern lesen sie die Dateien mit derselben Voreinstellung und Zuordnung wie die Quelle. Das Plugin behält nur seine Berechtigung; der Server importiert keine Plugin-Datei mehr. Siehe [Import-API](../api/import.md).
