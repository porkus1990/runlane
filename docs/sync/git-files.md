# Sync-Konnektor `git-files`

Stand: Paket SY-7. Vertrag: [Vertrag](vertrag.md). Der Konnektor liest Board-Dateien in einem Git-Repository und schreibt auf Wunsch zurück. Jede Datei, die auf das Pfadmuster passt, ist ein eigenes Board (Board-ID = Pfad der Datei); neue Dateien werden bei der Board-Erkennung gefunden.

## Konfiguration (Beispiel mit erfundenen Daten)

```json
{
  "repository": { "provider": "github", "owner": "beispiel", "name": "boards" },
  "branch": "main",
  "pathPattern": "board/projects/*.json",
  "format": "json",
  "mapping": {
    "boardName": "title",
    "columns": "columns[]",
    "columnId": "id",
    "columnTitle": "title",
    "cards": "cards[]",
    "cardId": "id",
    "fields": { "title": "title", "status": "column", "priority": "priority", "wer": "wer" }
  },
  "protected": ["wer"],
  "writeMode": "pull_request",
  "author": { "name": "Runlane", "email": "noreply@runlane.invalid" }
}
```

| Feld | Bedeutung |
|---|---|
| `repository` | Anbieter (`github`, `gitea`, `gitlab`), Besitzer, Name, bei Gitea/GitLab `baseUrl`. Der Zugang kommt aus der Verbindung der Quelle (Feld `token`). |
| `branch` | Zweig, aus dem gelesen wird (Standard `main`). |
| `pathPattern` | Glob: `*` ohne `/`, `**` mit `/`, `?` ein Zeichen. Nie außerhalb des Repositorys. |
| `format` | Nur `json`. YAML ist noch nicht unterstützt (es bräuchte eine neue Abhängigkeit). |
| `mapping` | Punkt-Pfade im Dokument: `boardName`, `columns`/`columnId`/`columnTitle`, `cards`/`cardId`. `fields` ordnet Feldschlüssel einem Pfad innerhalb der Karte zu (`status` ist das Feld für die Spalte). Listen enden auf `[]`. Es wird nichts ausgeführt. |
| `protected` | Feldschlüssel, die nie geschrieben werden, unabhängig vom Link. |
| `writeMode` | `pull_request` (Standard) oder `direct`. |
| `author` | Identität der Commits, Standard `Runlane <noreply@runlane.invalid>`. |

Weitere Schlüssel (alle Daten, es wird nichts ausgeführt; SY-8): `preset` (Name einer Voreinstellung, derzeit `personal-cockpit`, siehe [Cockpit](cockpit.md)), `mapping.cardColumn` (Pfad der Spalten-ID in der Karte), `mapping.derived` (abgeleitete Felder: `rules` mit Bedingungen auf Kartenfelder und `$group`, `list`, `text`; `rules` mit `write` darf die Spalte zurückschreiben), `allowWrite` (nur diese Feldschlüssel sind überhaupt schreibbar), `changeLog` (Verlaufsdatei, die im selben Commit einen Eintrag bekommt) und `boardOrder` (Datei, die die Reihenfolge der Boards festlegt).

Die Zuordnung der Felder zu Kartenfeldern und Spalten (Statuswerte, schreibbar/geschützt) steht wie bei jedem Konnektor am Link.

## Lesen

`listBoards` listet alle passenden Dateien (Name aus `boardName`, sonst Dateiname; Spalten aus `columns`). `pull` liefert die Karten einer Datei; die Version einer Karte ist der Hash genau dieser Karte, Änderungen anderer Karten derselben Datei ändern sie nicht. Dateien über 2 MiB werden abgelehnt (`permanent`), ungültiges JSON oder eine fehlende Kartenliste ergeben `invalid_config` nur für dieses Board; andere Boards laufen weiter. Einzelne unbrauchbare Karten machen das Board nicht ungültig: Einträge ohne Objekt, Karten ohne ID, eine zweite Karte mit bereits vergebener ID (die erste gilt) und Karten mit einem Feld über 64 KiB werden übersprungen; die Seite meldet ihre Zahl als `skipped`, der Lauf zählt sie als `skipped_invalid`. Zum Prüfen gegen ein lokales Repository (nur lesend, nie Push): `node scripts/check-git-files-profile.mjs <Pfad> --preset personal-cockpit`; der Bericht enthält nur Zahlen, keine Karteninhalte. Aus der Datei entfernte Karten meldet der nächste Pull als gelöscht (`deleted: true`; erkannt an den letzten bis zu 50 Dateiständen seit `since`), der Motor archiviert die Karte und löscht nie.

## Schreiben

Nur bei Richtung `two_way`; der Abgleich-Motor ruft `push` sonst nie auf. Je Änderung wird die Datei neu gelesen, die Karte per ID gefunden und nur das Feld gesetzt; Einrückung, Zeilenende und Schlussumbruch bleiben. Ist die Karte inzwischen anders als die Basisversion, ist das Ergebnis `conflict`. Ein abgeleitetes `rules`-Feld mit `write` wird über die Spalte geschrieben: Gibt die jetzige Spalte den Wert schon, bleibt die Karte dort; sonst die Spalte, in der die Karte laut Dateigeschichte zuletzt stand und die den Wert gibt, sonst die erste passende. `write.notByDefault` (Muster) schließt Titel aus, die einen Wert nur mangels Regel hätten; `write.create` (Wert → Titel) legt eine fehlende Spalte am Ende an (Profil `personal-cockpit`: `done` → „Erledigt“). Gibt es keinen Platz, wird nur dieses Feld nicht gesendet. Felder aus `protected` und nicht zugeordnete Felder werden mit `field_not_writable` abgelehnt, ebenso das Karten-ID-Feld. Neue Karten bekommen eine aus dem Idempotenzschlüssel abgeleitete ID; Löschen nimmt die Karte aus der Datei, aber nur, wenn die Zuordnung ausdrücklich `propagate_delete: true` setzt. Im Modus `pull_request` meldet der Abruf, was in einem offenen Pull Request wartet und was in einem ohne Merge geschlossenen stand; ein geschlossener Branch wird nie wiederverwendet oder überschrieben, die nächste Änderung geht in einen neuen (`…-2`). Das Profil `personal-cockpit` führt `updated`, `attention`, `wer`, `wann`, `check`, `runlane_card` und den Spaltennamen nicht mehr im Text, auch bei gespeicherten Quellen.

- **Pull-Request-Modus:** Commit auf den Zweig `runlane/sync/<Datei>-<Hash>` (fortlaufend, auf dem Stand des offenen Zweigs), dann Pull-Request öffnen, falls keiner offen ist. Ein bereits gemergter Zweig wird neu von `branch` aufgebaut.
- **Direkt:** Commit auf `branch`. Wurde der Zweig inzwischen verändert, wird einmal neu gelesen und wiederholt, danach `conflict`.

Es gibt nie einen Force-Push. Commits entstehen ohne Arbeitsverzeichnis und ohne Hooks; Repository-Code wird nie ausgeführt.

## Betrieb und Grenzen

Der Server hält einen Bare-Mirror je Repository unter `<Datenordner>/sync/git-files`; das Token geht nur über die Umgebung des einzelnen `git`-Prozesses, nie in URLs oder Logs. Voraussetzung: `git` ist installiert (im Server-Image enthalten). Grenzen: nur JSON, Formatierung wird über die Einrückung der Datei nachgebildet (stark abweichend formatierte Dateien ergeben größere Diffs), kein Webhook. Änderungen sieht der Server trotzdem nach Sekunden: er prüft den Stand des Branches mit `git ls-remote` ([Sofort-Abgleich](motor.md#sofort-abgleich)).
