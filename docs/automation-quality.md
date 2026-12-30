# Qualitätsprüfung und Auslieferung

Die Automatik wertet den jeweils letzten erfolgreichen Lauf aus. Ausstehende externe Aktionen, offene Punkte, fehlende oder fehlgeschlagene Pflichtprüfungen und unvollständige Teilaufgaben verhindern einen automatischen Abschluss. Eine unklare externe Wirkung muss zuerst abgeglichen werden. Eine automatische Reparatur nach roter CI braucht die Projekteinstellung `ci_repair`. Pro Commit wird höchstens eine Reparatur für dieselbe CI-Meldung gestartet. Für automatisierte Aufträge gelten insgesamt maximal zwei Reparaturrunden für Tests und CI. Bei erkennbaren Infrastrukturproblemen startet keine Codekorrektur.

## Abnahme auf GitHub

Die Projektregel muss zum Repository und zum Zielbranch passen. Der GitHub-Zugang braucht Leserechte für Pull Requests, Checks und Commit-Status. Runlane prüft die Commit-ID des Laufs gegen den aktuellen Stand des PR. Es verlangt mindestens einen abgeschlossenen erfolgreichen Check. Unvollständige Antworten, übersprungene und fehlgeschlagene Checks gelten nicht als Erfolg. Bei fehlendem Nachweis bleibt der Auftrag offen.

Für eine maschinelle Abnahme kann jede Zeile der Akzeptanzkriterien genau eine Prüfung benennen, etwa `- [ ] [ci:build]` oder `- [ ] [browser:checkout]`. Der Name muss exakt übereinstimmen. Für Browserprüfungen ist zusätzlich der bestandene Nachweis des konfigurierten Profils für denselben PR und Commit erforderlich. Er darf höchstens 24 Stunden alt sein. Freie Anforderungen erfordern eine persönliche Abnahme des geprüften Stands. Die Behauptung des ausführenden Agenten reicht hierfür nicht.

Bei einem aktivierten Review und grundsätzlich für Merge und Release prüft Runlane einen getrennten Review-Lauf für dieselbe Revision, dasselbe Repository und dieselben Kriterien. Offene wesentliche Befunde sperren den Abschluss. Für einen selbstständigen Merge müssen alle betroffenen Pfade einschließlich alter Dateinamen erlaubt sein. Schutzregeln und vorgeschriebene persönliche Freigaben bleiben wirksam.

**GitHub REST erlaubt beim Merge die Bindung an den Head, garantiert aber keine atomare Bindung an Zielbranch und dessen vorherige Revision.** Dieser Adapter führt deshalb keinen unbeaufsichtigten Merge aus. Ein regulär auf GitHub bestätigter Merge wird über den PR-Abgleich erkannt. Für einen zukünftigen Adapter mit atomarem Schutz existiert die Schnittstelle `GitProvider.mergeProtected`. Das Verhalten bei verlorener Bestätigung ist mit einem lokalen Anbieter getestet.

## Betriebsgrenze für Releases

Standardmäßig sind Auslieferung und automatische Rücknahme aus. Selbst das Ziel `release` erteilt keine Berechtigung, ein System zu verändern. Für den Betrieb sind ein ausdrücklich freigegebenes Repository, Branch und Pfade sowie eine aktive Regel im Modus `auto` nötig. Nur Nachweise für den bestätigten Merge-Commit werden verarbeitet.

1. Der Betreiber richtet auf einem Unix-Host ein privates Verzeichnis für `RUNLANE_RELEASE_EVIDENCE_DIR` ein. Es genügt für den bestätigten Nachweis einer unabhängig durchgeführten Auslieferung.
2. Optional aktiviert ein zweites privates Verzeichnis in `RUNLANE_RELEASE_REQUEST_DIR` die Übergabe an einen **separat bereitzustellenden** vertrauenswürdigen Deployment-Dienst. Die Verzeichnisse liegen außerhalb von `RUNLANE_DATA`, Repository und Runner-Zugriff. Dem Runner darf kein Zugriff unter derselben Benutzerkennung gewährt werden.
3. Verzeichnisse gehören root oder dem Serverbenutzer und erhalten Modus `0700`. Übergeordnete Verzeichnisse müssen gegen Änderungen durch Dritte geschützt sein. Für den Ausgang braucht der Server Schreibzugriff. Eingänge sind reguläre Dateien im Modus `0600`, maximal 16 KiB, ohne symbolische Links oder weitere Hardlinks. Der Betreiber veröffentlicht sie durch atomare Umbenennung. Weder Webhooks noch Ticketfelder sind Freigaben.

### Dateien des Betriebsdienstes

Alle Eingänge sind strikte JSON-Objekte ohne Zusatzfelder. Die vollständigen Schemata und ein ausführbares lokales Beispiel stehen in [release.ts](../apps/server/src/automation/release.ts) und [quality.test.ts](../apps/server/src/automation/quality.test.ts). Alle Zeiten sind ISO-8601 in UTC mit `Z`.

| Datei im Eingang | Erforderlicher Inhalt |
| --- | --- |
| `<run>.staging.json` | Identität und Freigabe mit `stage = staging` |
| `<run>.production.json` | Identität und getrennte Freigabe mit `stage = production` und zusätzlichem Messobjekt `staging` |
| `<run>.json` | Identität, Messobjekte `staging` und `production`, `production_authorized_at`, `rollback_authorized` als Boolean und optional `regression` mit `revision` und `observed_at` |

- Zur Identität gehören die ULIDs `project`, `repository`, `card`, `run`, die ganze Zahl `policy_version`, `branch` und `migration` aus `none`, `reversible`, `irreversible`, `unknown`.
- Jede Freigabe enthält `stage`, `authorized_at`, `expires_at`, `revision` als Merge-SHA mit 40 kleinen Hexzeichen, `previous` als geprüfte vorherige SHA der jeweiligen Umgebung und `artifact` als SHA-256 des Artefakts mit 64 kleinen Hexzeichen. Die Gültigkeit beträgt höchstens zwölf Stunden ab Freigabe.
- Jedes Messobjekt enthält `revision`, `previous`, `artifact`, `deployed_at`, `observed_until`, `smoke_passed` als Boolean, positive ganze `requests`, ganze `errors` und `baseline_rate` als vorherigen Fehleranteil von 0 bis 1.

Runlane veröffentlicht im Ausgang genau eine Datei je freigegebener Stufe unter demselben Namen. Sie enthält die Identität, die Freigabe ohne Messobjekt und die eindeutige `operation` in der Form `release:<run>:<stage>`. Der Dienst muss jede Operation dauerhaft deduplizieren, die gültige Freigabe und den aktuellen Ausgangsstand unmittelbar vor der Aktion erneut prüfen, die Integrität des Artefakts sicherstellen und ausschließlich fest konfigurierte Ziele und Abläufe ausführen. Unklare Zustellungen nach einem Absturz erfordern manuellen Abgleich und eine gültige Quittung. Das Löschen der Ausgangsdatei löst keine Wiederholung aus.

### Beobachtung und Störungen

Jede Umgebung muss mindestens 15 Minuten beobachtet werden. Die Produktion setzt einen erfolgreichen Staging-Test desselben Artefakts und eine spätere Produktionsfreigabe voraus. Der Fehleranteil darf weder 1 Prozent noch die bisherige Rate plus 0,5 Prozentpunkte überschreiten. Der letzte Produktionsnachweis muss jünger als 24 Stunden sein.

Ein negativer Funktionstest, eine Überschreitung oder eine bestätigte Regression für dieselbe Revision im Produktionsfenster führt zu einer verknüpften Vorfallkarte. Solange der Vorfall offen ist, gehen keine weiteren Auslieferungsanfragen für das Projekt heraus. Bei vorheriger Erlaubnis und bestätigter Umkehrbarkeit wird die Rückkehr zur vorherigen Version zur Prüfung angeboten. Runlane führt keine destruktive Rücknahme aus. Eine neue positive Quittung mit späterer Beobachtungszeit belegt die Erholung. Der Betriebsdienst muss die Überwachung nach Abschluss des Auftrags fortführen.
