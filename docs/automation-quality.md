# Qualitätsprüfung und Auslieferung

Die Automatik wertet den jeweils letzten erfolgreichen Lauf aus. Ausstehende externe Aktionen, offene Punkte, fehlende oder fehlgeschlagene Pflichtprüfungen und unvollständige Teilaufgaben verhindern einen automatischen Abschluss. Eine unklare externe Wirkung muss zuerst abgeglichen werden. Eine automatische Reparatur nach roter CI braucht die Projekteinstellung `ci_repair`. Pro Commit wird höchstens eine Reparatur für dieselbe CI-Meldung gestartet. Für automatisierte Aufträge gelten insgesamt maximal zwei Reparaturrunden für Tests und CI. Bei erkennbaren Infrastrukturproblemen startet keine Codekorrektur.

## Abnahme auf GitHub

Die Projektregel muss zum Repository und zum Zielbranch passen. Der GitHub-Zugang braucht Leserechte für Pull Requests, Checks und Commit-Status. Runlane prüft die Commit-ID des Laufs gegen den aktuellen Stand des PR. Es verlangt mindestens einen abgeschlossenen erfolgreichen Check. Unvollständige Antworten, übersprungene und fehlgeschlagene Checks gelten nicht als Erfolg. Bei fehlendem Nachweis bleibt der Auftrag offen.

Für eine maschinelle Abnahme kann jede Zeile der Akzeptanzkriterien genau eine Prüfung benennen, etwa `- [ ] [ci:build]` oder `- [ ] [browser:checkout]`. Der Name muss exakt übereinstimmen. Für Browserprüfungen ist zusätzlich der bestandene Nachweis des konfigurierten Profils für denselben PR und Commit erforderlich. Er darf höchstens 24 Stunden alt sein. Freie Anforderungen erfordern eine persönliche Abnahme des geprüften Stands. Die Behauptung des ausführenden Agenten reicht hierfür nicht.

Bei einem aktivierten Review und grundsätzlich für Merge und Release prüft Runlane einen getrennten Review-Lauf für dieselbe Revision, dasselbe Repository und dieselben Kriterien. Offene wesentliche Befunde sperren den Abschluss. Für einen selbstständigen Merge müssen alle betroffenen Pfade einschließlich alter Dateinamen erlaubt sein. Schutzregeln und vorgeschriebene persönliche Freigaben bleiben wirksam.

**GitHub REST erlaubt beim Merge die Bindung an den Head, garantiert aber keine atomare Bindung an Zielbranch und dessen vorherige Revision.** Dieser Adapter führt deshalb keinen unbeaufsichtigten Merge aus. Ein regulär auf GitHub bestätigter Merge wird über den PR-Abgleich erkannt.

### Geschützter Merge über einen autorisierten Host

Ein Betreiber kann für einen GitHub-kompatiblen Host mit atomarer Schutzprüfung `RUNLANE_PROTECTED_MERGE_DIR` setzen. In diesem privaten Verzeichnis muss je freigegebenem Repository ein Unix-Socket `<repository>.sock` eines vertrauenswürdigen Host-Adapters bereitstehen. Für sämtliche Sockets gelten Modus `0600`, dieselben Besitzregeln wie für die unten genannten Dateien und höchstens 103 Bytes für den vollständigen Pfad. Die beiden Aufrufe verwenden HTTP POST mit `application/json` und erwarten HTTP 200 mit höchstens 16 KiB JSON. Runlane übergibt keine GitHub-Token.

1. Bei `/v1/check` übermittelt Runlane das Objekt `target` direkt im Body. Die Felder sind `protocol = runlane.merge-cas.v1`, die IDs `project` und `repository`, `owner`, `name`, PR-Nummer `number`, Quell-SHA `head`, Zielbranch `branch` und bisherige Ziel-SHA `base`. Der Host bestätigt ein identisches `target`, die drei Booleans `authorized`, `protected` und `atomic` mit Wert `true` sowie ein kurzlebiges Einmalticket `ticket` aus 24 bis 160 alphanumerischen Zeichen, Bindestrichen oder Unterstrichen.
2. Direkt vor dem Merge holt der Server erneut die Git-Daten und das Ticket ein. Nach erneuter Prüfung der Berechtigung ruft er `/v1/merge` mit `target`, `ticket` und der stabilen `operation` auf. Der Host muss die Operation deduplizieren und beim Schreiben PR-Nummer, beide Revisionen, Branch, Berechtigung, Schutzregeln und verlangte Freigaben **in derselben Transaktion** prüfen. Ein Dienst, der erst liest und dann GitHub REST aufruft, erfüllt diesen Vertrag nicht.
3. Auch bei Antwortverlust liest Runlane den PR erneut über den regulären Anbieter. Erst der bestätigte Merge-Commit genügt. Bleibt die Wirkung offen, wird die Operation nicht erneut gesendet. Ohne Host-Adapter oder bei abweichenden Angaben bleibt die persönliche Prüfung erforderlich.

Die Implementierung steht in [protected.ts](../apps/server/src/git/protected.ts). Ein passender Testanbieter ist im [lokalen Pilot](../apps/server/src/automation/release-pilot.test.ts) enthalten. Ein realer Host mit diesen Garantien wurde nicht kontaktiert.

## Betriebsgrenze für Releases

Standardmäßig sind Auslieferung und automatische Rücknahme aus. Selbst das Ziel `release` erteilt keine Berechtigung, ein System zu verändern. Für den Betrieb sind ein ausdrücklich freigegebenes Repository, Branch und Pfade sowie eine aktive Regel im Modus `auto` nötig. Nur Nachweise für den bestätigten Merge-Commit werden verarbeitet.

1. Der Betreiber richtet auf einem Unix-Host ein privates Verzeichnis für `RUNLANE_RELEASE_EVIDENCE_DIR` ein. Es genügt für den bestätigten Nachweis einer unabhängig durchgeführten Auslieferung.
2. Optional aktiviert ein zweites privates Verzeichnis in `RUNLANE_RELEASE_REQUEST_DIR` die Übergabe an einen Deployment-Dienst. Die Verzeichnisse liegen außerhalb von `RUNLANE_DATA`, Repository und Runner-Zugriff. Dem Runner darf kein Zugriff unter derselben Benutzerkennung gewährt werden. Der Server und der Worker müssen dieselben absoluten Pfade verwenden.
3. Verzeichnisse gehören root oder dem Serverbenutzer und erhalten Modus `0700`. Übergeordnete Verzeichnisse müssen gegen Änderungen durch Dritte geschützt sein. Für den Ausgang braucht der Server Schreibzugriff. Eingänge sind reguläre Dateien im Modus `0600`, maximal 16 KiB, ohne symbolische Links oder weitere Hardlinks. Der Betreiber veröffentlicht sie durch atomare Umbenennung. Weder Webhooks noch Ticketfelder sind Freigaben.

### Dateien des Betriebsdienstes

Alle Eingänge sind strikte JSON-Objekte ohne Zusatzfelder. Die vollständigen Schemata und ausführbare Beispiele stehen in [release-protocol.ts](../apps/server/src/automation/release-protocol.ts), [quality.test.ts](../apps/server/src/automation/quality.test.ts) und [release-pilot.test.ts](../apps/server/src/automation/release-pilot.test.ts). Alle Zeiten sind ISO-8601 in UTC mit `Z`.

| Datei im Eingang | Erforderlicher Inhalt |
| --- | --- |
| `<run>.staging.json` | Identität und Freigabe mit `stage = staging` |
| `<run>.production.json` | Identität und getrennte Freigabe mit `stage = production` und zusätzlichem Messobjekt `staging` |
| `<run>.rollback.json` | Separate Freigabe mit `stage = rollback`. `revision` und `artifact` bezeichnen die geprüfte frühere Produktion. `previous` ist der neue Merge-Commit. Die Freigabe muss vor Produktionsbeginn vorliegen und beim Rückweg noch gelten. |
| `<run>.json` | Identität, Messobjekte `staging` und `production`, `production_authorized_at`, `rollback_authorized` als Boolean und optional `regression` mit `revision` und `observed_at` |

- Zur Identität gehören die ULIDs `project`, `repository`, `card`, `run`, die ganze Zahl `policy_version`, `branch` und `migration` aus `none`, `reversible`, `irreversible`, `unknown`.
- Jede Freigabe enthält `stage`, `authorized_at`, `expires_at`, `revision` als Merge-SHA mit 40 kleinen Hexzeichen, `previous` als geprüfte vorherige SHA der jeweiligen Umgebung und `artifact` als SHA-256 des Artefakts mit 64 kleinen Hexzeichen. Die Gültigkeit beträgt höchstens zwölf Stunden ab Freigabe.
- Jedes Messobjekt enthält `revision`, `previous`, `artifact`, `deployed_at`, `observed_until`, `smoke_passed` als Boolean, positive ganze `requests`, ganze `errors` und `baseline_rate` als vorherigen Fehleranteil von 0 bis 1.

Runlane veröffentlicht im Ausgang genau eine Datei je freigegebener Stufe unter demselben Namen. Sie enthält die Identität, die Freigabe ohne Messobjekt und die eindeutige `operation` in der Form `release:<run>:<stage>`. Der Dienst muss jede Operation dauerhaft deduplizieren, die gültige Freigabe und den aktuellen Ausgangsstand unmittelbar vor der Aktion erneut prüfen, die Integrität des Artefakts sicherstellen und ausschließlich fest konfigurierte Ziele und Abläufe ausführen. Unklare Zustellungen nach einem Absturz erfordern manuellen Abgleich und eine gültige Quittung. Das Löschen der Ausgangsdatei löst keine Wiederholung aus.

### Mitgelieferten Worker starten

Der Prozess ist optional. Ohne `RUNLANE_RELEASE_WORKER=1` bleibt die bisherige Dateiübergabe erhalten. Niemals einen zweiten Verbraucher parallel für dieselben Ausgänge aktivieren. Vor dem Start in Server und Worker dieselben vier Umgebungsvariablen setzen. Das Beispiel verwendet Arbeitsverzeichnisse auf einem einzelnen Linux-Host.

```sh
export RUNLANE_DATA=/srv/runlane/data
export RUNLANE_RELEASE_EVIDENCE_DIR=/srv/runlane/receipts
export RUNLANE_RELEASE_REQUEST_DIR=/srv/runlane/delivery
export RUNLANE_RELEASE_WORKER=1
node apps/server/src/automation/release-worker.ts
```

Der [Worker](../apps/server/src/automation/release-worker.ts) benötigt keine GitHub-Zugangsdaten oder Datenbankschlüssel. Er lauscht auf `worker.sock` im Ausgang und führt keine selbstständigen Wiederholungen aus. Der Server startet die Prüfung, kontrolliert danach erneut den jeweils aktuellen Auftrag und reserviert den Sendeversuch dauerhaft. Erst dann aktiviert er das fünf Sekunden gültige Einmalticket. Der Worker prüft die Freigabedateien erneut und legt vor dem Zugriff auf die Zielumgebung `<run>.<stage>.reserved.json` an. Bei unklarer Antwort liest er den tatsächlichen Stand. Die Datei muss auch bei einem Neustart erhalten bleiben.

Für jedes Projekt stellt der Betreiber im Ausgang die beiden Umgebungsadapter `<project>.staging.sock` und `<project>.production.sock` bereit. Keine URL und kein auszuführender Befehl kommen aus dem Auftrag. Beide Adapter verwenden dieselben HTTP- und Socketregeln wie der Merge-Adapter.

| Aufruf | Vertrag |
| --- | --- |
| `POST /v1/state` | Der Body ist der vollständige Auftrag aus der Ausgangsdatei. Die Antwort enthält `operation` der installierten Version oder anfangs `null`, das aktuelle Messobjekt `observation` und optional `regression`. Der Zustand muss aus der tatsächlich laufenden Umgebung stammen. |
| `POST /v1/apply` | Der Body enthält den Auftrag als `request` sowie `expected` mit bisheriger `operation`, `revision`, `artifact` und `deployed_at`. Bei der Produktion kommt der geprüfte Stand `staging` hinzu. Der Adapter prüft Ziel, Frist, unveränderte Ausgangsversion und Artefakt-Hash unmittelbar beim atomaren Wechsel. Jeder Vorgangsschlüssel darf höchstens einmal wirken. Auch eine erfolgreiche Antwort genügt erst nach dem anschließenden Standabgleich. |

Der Worker erstellt nach gesunder Staging-Beobachtung `<run>.staging-observed.json`. Die verantwortliche Person oder der autorisierte Freigabedienst übernimmt genau dieses Objekt als `staging`, gibt den Rückweg frei und erteilt erst danach die Produktionsfreigabe. Der Worker prüft das laufende Staging unmittelbar vor dem Wechsel erneut. Nach der Produktion erzeugt er die Quittung `<run>.json`. Ein unabhängiger Auslieferungsdienst kann dieselbe Quittung für eine manuelle Veröffentlichung bereitstellen.

Beim Abschalten zuerst die Automatik im Projekt pausieren, laufende Vorgänge abgleichen und anschließend den Worker per SIGTERM beenden. Nach einem harten Abbruch vor dem Neustart überprüfen, ob noch ein Dienst auf dem Socket lauscht. Verwaiste Socket-Dateien erst nach dieser Prüfung entfernen. Für die vollständige Rückkehr zum reinen Nachweisbetrieb zusätzlich die Ausgangskonfiguration entfernen.

### Beobachtung und Störungen

Jede Umgebung muss mindestens 15 Minuten beobachtet werden. Die Produktion setzt einen erfolgreichen Staging-Test desselben Artefakts und eine spätere Produktionsfreigabe voraus. Der Fehleranteil darf weder 1 Prozent noch die bisherige Rate plus 0,5 Prozentpunkte überschreiten. Der letzte Produktionsnachweis muss jünger als 24 Stunden sein.

Ein negativer Funktionstest, eine Überschreitung oder eine bestätigte Regression für dieselbe Revision im Produktionsfenster führt zu einer verknüpften Vorfallkarte. Solange der Vorfall offen ist, gehen keine weiteren Auslieferungsanfragen für das Projekt heraus. **Automatisches Ausliefern und Zurücksetzen setzen `migration = none` voraus.** Bei einer Datenmigration oder unbekanntem Zustand entscheidet eine Person.

Der Worker setzt nur mit gesonderter vorheriger Freigabe, unverändertem fehlerhaftem Produktionsstand, weiter vorhandener Störung und belegtem gesunden Ausgangsartefakt zurück. Er prüft die zurückgekehrte Version erneut über das Beobachtungsfenster. Das Ergebnis erscheint als `<run>.rollback-observed.json` und als Bestätigung im Vorfall. Der ursprüngliche Release-Auftrag bleibt offen. Der Betriebsdienst muss die Überwachung nach Abschluss des Auftrags fortführen.

### Lokaler Prüfumfang

Die [Fehlertests für Git und CI](../apps/server/src/automation/quality-faults.test.ts) bauen die Dienste und Repositories für jede Unterbrechung aus dem SQLite-Zustand neu auf. Die [Auslieferungstests](../apps/server/src/automation/release-faults.test.ts) lassen die Dateien bestehen und starten die Worker-Logik neu. Jede kritische Reihenfolge wird 100-mal geprüft. Der [Pilot](../apps/server/src/automation/release-pilot.test.ts) führt einen echten HTTP-Auftrag mit simulierten Ausführern und Anbietern über lokale Unix-Sockets durch. Gemessen werden der gesunde Abschluss und die Rückkehr nach einer Regression. Testzeiten sind simuliert, externe Dienste und echte Auslieferungsziele bleiben offen.
