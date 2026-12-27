# Sync-Konnektor `git-issues`

Stand: Paket SY-6. Vertrag: [Vertrag](vertrag.md), Motor: [Motor](motor.md). Der Konnektor `git-issues` ist der bisherige Issue-Abgleich (`issues/service.ts`) hinter dem allgemeinen Konnektor-Vertrag. Er ist eingebaut und steht im Konnektor-Verzeichnis neben den Konnektoren aus Plugins.

## Konfiguration einer Quelle

| Feld | Bedeutung |
|---|---|
| `provider` | `github` (Standard), `gitea` oder `gitlab` |
| `base_url` | Serveradresse, Pflicht bei Gitea und GitLab (gleiche Prüfung wie bei den Git-Verbindungen) |
| `repositories` | Liste `{owner, name}`; je Repository ein Board (`owner/name`). Ohne Liste: alle Repositories, die die Verbindung sieht (Obergrenze des Anbieters, bei 2000 Einträgen meldet die Liste `truncated`) |
| `scope` | `open`: nur offene Issues (Import). `all`: auch geschlossene Issues bereits bekannter Karten (zwei Richtungen) |
| `comments` | Kommentare der Issues mitlesen (zwei Richtungen) |

Die Zugangsdaten stammen aus der Verbindung der Quelle (Fine-grained Token); der Konnektor liest sie nie selbst und schreibt sie in keine Fehlermeldung.

## Verhalten

- **Lesen:** Issues (nie Pull Requests) mit Titel, Text, Status (`open`/`closed`), Labels, Adresse, Nummer und Kommentaren, über die vorhandenen Provider-Funktionen. GitHub: ETag, `since`, Seiten; ein langer Lauf wird über den Cursor fortgesetzt (nichts wird still abgeschnitten); ein Limit des Anbieters wird zu `rate_limited` mit der vom Anbieter genannten Wartezeit, der Motor pausiert den Link bis dahin. Der Konnektor merkt sich ETag, eigenen Cursor und letzten Vollabgleich je Repository und Verbindung in den Einstellungen (`sync.git_issues.state.*`), nie weiter zurück als der Hinweis `since` des Motors; mindestens täglich ein Vollabgleich.
- **Geschlossene Issues** erzeugen nie eine Karte: sie werden nur geliefert, wenn das Issue schon einmal offen geliefert wurde (dann wandert die Karte in die Spalte der Rolle `done`).
- **Schreiben** (`push`, nur bei Richtung `two_way`): Titel, Text und Status eines vorhandenen Issues; die Version eines Issues ist sein `updated_at`, ein Schreibversuch auf eine veraltete Version ergibt `conflict`. Labels, Adresse und Nummer sind nicht schreibbar. Anlegen eines Issues kann der Konnektor, der Motor schickt es für Karten ohne Issue nicht. Löschen gibt es nicht (Fähigkeit `delete` fehlt). Kommentare nach außen über `addComment`.
- **Webhook** (nur GitHub): Signatur `X-Hub-Signature-256` mit dem Geheimnis des Links (nicht dem der Verbindung), Liefer-ID `X-GitHub-Delivery` für den Wiederholungsschutz, nur Issue-Ereignisse nennen ein Board. Eingang: `POST /api/v1/sync/hooks/:link`, siehe [Webhooks](webhooks.md).
- **Sofort-Abgleich** (`probe`): je Repository eine bedingte Anfrage mit eigenem ETag (bei GitHub zählt eine `304`-Antwort nicht gegen das Limit). Je Prüfung höchstens 20 Repositories, der Rest kommt reihum dran; Gitea und GitLab werden je Repository höchstens einmal je Minute gefragt. Was `pull` sich merkt, bleibt unberührt. Gelöschte oder verschobene Issues bemerkt erst der Lauf nach Zeitplan.
- **Fähigkeiten:** `pull`, `push`, `comments`, bei GitHub zusätzlich `webhook`.
- Texte aus Issues sind fremd: Kommentare kommen als `system`-Kommentar mit Kopfzeile, nichts davon startet einen Lauf (Akteur `sync:<Link>`).

## Umstellung vom alten Abgleich

Der Motor ist der Standard für den Issue-Abgleich. `RUNLANE_ISSUE_SYNC_ENGINE=0` hält den alten Dienst am Laufen (veraltet, wird entfallen). Auch Repositories über eine GitHub App gleicht der Motor ab: der Konnektor bekommt je Repository ein kurzlebiges Installations-Token (nur im Arbeitsspeicher, nie der private Schlüssel); andere Konnektoren können eine App-Verbindung nicht nutzen. Ein von Hand pausierter Link bleibt auch nach einem Neustart oder einer Änderung von `issue_sync` pausiert. Beim ersten Start mit dem Motor läuft einmalig die Übernahme (Marker `sync.migrated_issue_sync` in den Einstellungen, Audit `sync.migrated_issue_sync` mit Zahlen):

- Für jedes Projekt mit `issue_sync` ungleich `off` und jedes verknüpfte GitHub-Repository entsteht ein Link. Quellen gibt es je Verbindung und Umfang (`open` für `import`, `all` für `two_way`), Zeitplan alle fünf Minuten wie bisher, Konfliktregel `runlane_leads` (ein vorhandener Link mit `latest_wins` wird einmal umgestellt, eine spätere eigene Wahl bleibt), Richtung wie die Einstellung.
- Zuordnung: offen landet in der Spalte der Rolle `backlog` (sonst `todo`), geschlossen in der Rolle `done`; Titel, Text und Labels werden zugeordnet; bei `two_way` sind Titel, Text und Status schreibbar.
- Jede mit einem Issue verknüpfte Karte (auch archivierte) wird als `sync_items`-Zeile mit Basiswerten aus dem alten Zustand übernommen: keine Karte entsteht doppelt, nichts wird zurückgespiegelt, der erste Lauf ändert nichts. Bereits gelesene Kommentare gelten als gelesen. ETag, `since`, Vollabgleich, Fortsetzungsseite und die Pause nach einem Limit werden übernommen.
- Das Projektfeld `defaults.issue_sync` bleibt gültig: eine Änderung stellt den Link um (`off` pausiert ihn, `import`/`two_way` legt ihn an oder verschiebt ihn in die Quelle mit dem passenden Umfang). Der alte Dienst lässt Repositories mit Link aus.
- `POST /api/projects/:id/issues/sync` bleibt als veralteter Alias (Header `Deprecation: true`, `Link: …; rel="successor-version"`), führt die Links des Projekts aus und antwortet in der alten Form. Ein Webhook an der alten Adresse einer Verbindung startet die Links des Repositories.
- Schalter wieder aus oder wieder an (E-54): Es gleicht immer genau ein Weg je Repository ab. Mit `RUNLANE_ISSUE_SYNC_ENGINE=0` führt der Motor `git-issues`-Links nicht aus, deren Repository der alte Dienst abgleicht (Projekt-Modus ungleich `off`): beim Start werden sie pausiert (Hinweis „wartet auf die Umstellung"), das Ausführen ergibt 409 `sync.link_held`. Der alte Dienst gleicht dann alle Repositories ab und bekommt den Zustand aus den Elementen (was seit dem letzten Abgleich lokal geändert wurde, entscheidet er nach „neuere Änderung gewinnt"). Beim erneuten Einschalten (Variable entfernt) läuft die Übernahme noch einmal (Marker `sync.issue_engine_active`): Elemente bekommen den Zustand des alten Dienstes als Basis, Karten, die er angelegt hat, bekommen Elemente. Karten des Motors (`external_ref.provider: sync`) erkennt der alte Dienst als Issue-Karten.

Bekannte Unterschiede zum alten Dienst (bewusst, durch das Regelwerk des Motors; `apps/server/src/issues/issues.test.ts` läuft mit und ohne den Schalter, nur diese Stellen sind dort mit `ENGINE` markiert):

- `import` hält die Karten danach aktuell (der alte Dienst legte nur an); in das Issue wird nie geschrieben.
- Die Herkunft einer Karte steht als `external_ref` mit `provider: sync`, `type: git-issues`, externer ID (Nummer) und Link-ID statt `github`/`issue`/`owner/name#n`.
- Kommentare tragen die Kopfzeile „(external, git-issues)“ statt „auf GitHub“.
- Offene Issues landen nie in einer Spalte mit Auslöser, sondern in der nächsten sicheren Spalte (Regel 1 des Plans); der alte Dienst legte sie dort ab.
- Es gilt `runlane_leads`: Änderungen am Issue ändern vorhandene Karten nicht, sondern stehen als Hinweis an der Karte; lokale Änderungen an zweiseitigen Links gehen zurück. Das Kartenereignis `issue_conflict` gibt es nicht mehr.
- Ein langer Abgleich hält nach 20 Seiten an (Lauf meldet `truncated`) und macht beim nächsten Lauf an der Seite weiter; die Zahl der gelesenen Einträge steht nicht mehr im Ergebnis der Schnittstelle (nur ob abgeschnitten wurde).
- Ein Schalten auf `two_way` oder aus der Pause veröffentlicht vorher geschriebene Kommentare nicht, wie bisher. Beim Verschieben einer Karte in eine offene Spalte sendet der Motor den Status `open:<Rolle>`, den der Konnektor als `open` liest.
