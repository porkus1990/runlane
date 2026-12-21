# Der Runlane-Arbeitsbereich

## Von der Übersicht zur Entscheidung

Die **Übersicht** zeigt offene Entscheidungen, laufende Aufträge und die Warteschlange. Der Filter neben „Posteingang“ blendet Prüfungen aus, wenn du dich auf Rückfragen und Hindernisse konzentrieren möchtest. Im **Posteingang** öffnest du die betroffene Karte oder eine ausstehende Freigabe. Die Zahl in der Navigation zählt Karten.

Das **Board** fasst die sichtbaren Projekte zusammen. Wähle im Projektfilter ein Projekt aus. Der Filter bleibt in der URL erhalten. Öffne eine Karte, ändere sie und schließe sie, um zur Auswahl zurückzukehren. Die benutzerdefinierten Spalten, Regeln und Drag-and-drop-Funktionen findest du im jeweiligen Projekt.

| Bereich | Was dort erscheint |
| --- | --- |
| Offen | Ideen, vorbereitete Aufgaben und Karten ohne aktiven Lauf, etwa vor einem Termin |
| Umsetzung | Eingereihte und aktuell ausgeführte Läufe |
| Braucht dich | Verhinderte Starts, Rückfragen, Freigaben, fehlgeschlagene Läufe, Blockaden und Prüfungen |
| Erledigt | Karten in einer Abschlussspalte ohne ausstehenden Handlungsbedarf |

## Wenn eine Aufgabe nicht startet

1. Öffne die Karte mit dem Hinweis **Nicht gestartet**. Ergänze die Beschreibung und verknüpfe bei Code-Aufgaben ein Repository. Die Verbindung wird über das Besitzerkonto eingerichtet.
2. Prüfe, ob es einen passenden Runner gibt. Das Besitzerkonto sieht auch den Status des gewählten Ausführers. Bei einem offline geschalteten oder beschäftigten Runner kannst du den Auftrag einreihen.
3. Schließe offene Abhängigkeiten ab. Ein automatisch vorgemerkter Auftrag wartet auf seine Voraussetzungen. Nach einem abgewiesenen Start kannst du den Lauf von der Karte aus neu anstoßen.

Ein abgewiesener Start erzeugt ein Ereignis im Kartenverlauf. Der Hinweis bleibt nach dem Neuladen und beim Bearbeiten erhalten. Ein neuer Lauf oder ein Wechsel der Spalte ersetzt ihn.

## Änderungen prüfen

Öffne an einem offenen GitHub-Pull-Request **Änderungen prüfen**. Vorher und Nachher sind Ausschnitte des Patches. GitHub kann große Änderungen kürzen. Im Prüfbericht siehst du die verfügbaren Checks, das letzte Laufergebnis und hinterlegte Akzeptanzkriterien. Für den visuellen Vergleich kannst du zwei Screenshots auswählen. Diese bleiben lokal im Browser und werden beim Schließen verworfen.

- **Auf GitHub kommentieren** veröffentlicht den eingegebenen Kommentar am Pull Request.
- **Nachbesserung anfordern** startet mit deinem Feedback einen weiteren Agentenlauf, wenn ein abgeschlossener Lauf vorliegt.
- **Abnehmen** verschiebt die Karte nach Bestätigung in eine Abschlussspalte ohne Startautomatik. Dabei prüft der Server den Pull Request, Commit, Zielbranch und Checkstatus erneut. Offene oder fehlgeschlagene Checks und laufende Aufträge verhindern die Abnahme. Der Pull Request bleibt offen.
- **Mergen** ist eine gesonderte Aktion mit eigener Bestätigung.

Abnahme und Merge sind dem Besitzerkonto vorbehalten. Die bestehenden Projektrollen für Einsicht und Kommentare gelten weiterhin.

## Integrationen

Unter **Integrationen** verwaltet das Besitzerkonto GitHub, GitLab, Gitea oder Forgejo, Anthropic, OpenAI und die vorhandenen Plugins. Für Gmail und Google Kalender werden ein aktiviertes Plugin und ein geprüftes Konto mit den notwendigen Berechtigungen benötigt. Der Filter „Verbunden“ zeigt Dienste mit einem passenden geprüften Zugang. Prüfe in der Detailansicht die einzelnen Konten.

## Ausblick auf weitere Konnektoren

Die folgenden Schritte sind Vorschläge. Sie setzen eigene Entwicklung und Tests gegen die jeweiligen Dienste voraus.

1. **n8n und eigene Systeme** erhalten signierte Ereignisse für Rückfragen, fehlgeschlagene Läufe und Prüfungen. Dazu gehören stabile Ereignis-IDs, Wiederholungen und ein Zustellprotokoll.
2. **Linear oder Jira** verknüpfen ein Ticket mit einer Karte und melden zunächst nur Pull Request und Ergebnis zurück. Ein importierter Text darf keinen Lauf auslösen.
3. **Sentry** bündelt wiederkehrende Fehler zu einer Karte pro Fehlergruppe. Sensible Daten müssen vor dem Import entfernt werden.
4. **Google Drive und Notion** liefern ausgewählte Dokumente als Kontext mit Quellenangabe. Der Zugriff muss die Berechtigungen im Quellsystem berücksichtigen.

## Technische Hinweise

`GET /api/workspace` liefert die Kartenübersicht der freigegebenen, aktiven Projekte ohne Beschreibungen, Prompts oder Protokolle. `POST /api/cards/:id/pull-request/accept` erwartet `url`, `sha`, `base` und `checks` aus der Prüfung. Die Abnahme verwendet den bestehenden Kartenverlauf und das Auditprotokoll. Es ist keine Datenbankmigration nötig.

Die Desktop- und Mobilabläufe werden in `e2e/workspace.spec.ts` mit Beispielprojekten und einer simulierten GitHub-Antwort geprüft. Die Dateien unter `apps/web/public/design` enthalten Inter, Lucide-Symbole, Dienstlogos aus Simple Icons und die Bergillustration. Lizenztexte liegen im selben Verzeichnis.
