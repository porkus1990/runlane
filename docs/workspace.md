# Der Runlane-Arbeitsbereich

Die [Gesamtanalyse](gesamtanalyse.md) vergleicht den Arbeitsbereich mit der ersten Produktprüfung. Sie enthält die Ergebnisse des Bildvergleichs, die Grenzen der Integrationen und die noch offenen Abnahmetests.

## Von der Übersicht zur Entscheidung

Die **Übersicht** zeigt offene Entscheidungen, laufende Aufträge und die Warteschlange. Die Schaltfläche „Braucht dich“ blendet Prüfungen aus, wenn du dich auf Rückfragen und Hindernisse konzentrieren möchtest. Im **Posteingang** öffnest du die Aufgabe oder eine ausstehende Freigabe. Die Aufgabenkennung und „Auftragsdetails“ führen zum vollständigen Karteneditor. Die Zahl in der Navigation zählt Karten.

„Neue Aufgabe“ legt einen Entwurf ohne Startautomatik im gefilterten Board ab. Weitere Aufgabentypen wählst du im Karteneditor. Über das Konto erreichst du Freigaben, Import, Hilfe, Sprache, Abmeldung und den Laufverlauf. „Demo zurücksetzen“ öffnet eine neue, getrennte Simulation. Gespeicherte Projekte bleiben unverändert.

Das **Board** fasst die sichtbaren Projekte zusammen. Wähle im Projektfilter ein Projekt aus. Der Filter bleibt in der URL erhalten. Öffne eine Karte, ändere sie und schließe sie, um zur Auswahl zurückzukehren. Bei gesetztem Filter führt der Titel „Board“ zum Projektboard. Die benutzerdefinierten Spalten, Regeln und Drag-and-drop-Funktionen findest du im jeweiligen Projekt.

| Bereich | Was dort erscheint |
| --- | --- |
| Offen | Ideen, vorbereitete Aufgaben und Karten ohne aktiven Lauf, etwa vor einem Termin |
| Umsetzung | Eingereihte und aktuell ausgeführte Läufe |
| Braucht dich | Verhinderte Starts, Rückfragen, Freigaben, fehlgeschlagene Läufe, Blockaden und Prüfungen |
| Erledigt | Karten in einer Abschlussspalte ohne ausstehenden Handlungsbedarf |

## Wenn eine Aufgabe nicht startet

1. Öffne die Karte mit dem Hinweis **Nicht gestartet**. Ergänze die Beschreibung und verknüpfe bei Code-Aufgaben ein Repository. Die Verbindung wird über das Besitzerkonto eingerichtet.
2. Prüfe, ob es einen passenden Runner gibt. Das Besitzerkonto sieht auch den Status des gewählten Ausführers. Die Startseite der Aufgabe bietet zugelassene Online- und beschäftigte Runner an. Bei fehlender Verbindung kannst du den Auftrag über den Karteneditor einreihen.
3. Schließe offene Abhängigkeiten ab. Ein automatisch vorgemerkter Auftrag wartet auf seine Voraussetzungen. Nach einem abgewiesenen Start kannst du den Lauf von der Karte aus neu anstoßen.

Ein abgewiesener Start erzeugt ein Ereignis im Kartenverlauf. Der Hinweis bleibt nach dem Neuladen und beim Bearbeiten erhalten. Ein neuer Lauf oder ein Wechsel der Spalte ersetzt ihn.

## Änderungen prüfen

Öffne **Ergebnis prüfen** oder wähle am offenen GitHub-Pull-Request **Änderungen prüfen**. Der Prüfbericht zeigt die verfügbaren Checks, das letzte Laufergebnis, offene Punkte und hinterlegte Akzeptanzkriterien. Die Abnahme verwendet die geprüfte Commit-ID.

**Vorher** und **Nachher** laden die im Pull Request geänderten Dateien `.runlane/before.png` und `.runlane/after.png` über die GitHub-API für den geprüften Commit. Pro PNG gelten höchstens 1 MiB und 16 Millionen Pixel. Eine optionale Zeile `Runlane-Preview: example.org/start` im PR-Text liefert die sichtbare Beschriftung. Die angegebene Adresse wird nicht aufgerufen. Nimm nur Bilder ohne vertrauliche Inhalte ins Repository auf. Runlane führt beim Öffnen keinen Projektcode aus und erstellt die Bilder nicht selbst.

Fehlt ein Bild, erklärt die Seite den Grund für die Codeansicht. **Diff** zeigt Änderungen, Kommentarfeld und einen optionalen lokalen Screenshot-Vergleich. Die ausgewählten Bilder bleiben im Browser und werden beim Schließen verworfen. GitHub kann große Änderungen kürzen.

- **Auf GitHub kommentieren** veröffentlicht den eingegebenen Kommentar am Pull Request.
- **Nachbesserung anfordern** startet mit deinem Feedback einen weiteren Agentenlauf, wenn ein abgeschlossener Lauf vorliegt.
- **Abnehmen** verschiebt die Karte nach Bestätigung in eine Abschlussspalte ohne Startautomatik. Dabei prüft der Server den Pull Request, Commit, Zielbranch und Checkstatus erneut. Offene oder fehlgeschlagene Checks und laufende Aufträge verhindern die Abnahme. Der Pull Request bleibt offen.
- **Mergen** ist eine gesonderte Aktion mit eigener Bestätigung.

Abnahme und Merge sind dem Besitzerkonto vorbehalten. Die bestehenden Projektrollen für Einsicht und Kommentare gelten weiterhin.

## Integrationen

Die neun Karten entsprechen dem Entwurf. GitHub, Gmail und Google Kalender nutzen die bestehenden Zugänge. Für die beiden Google-Dienste sind ein aktiviertes Plugin und die erforderlichen OAuth-Berechtigungen nötig. GitLab, Gitea oder Forgejo, Anthropic, OpenAI und zusätzliche Plugins bleiben in den Einstellungen erreichbar.

Das Besitzerkonto kann sechs weitere Zugänge anlegen, prüfen und löschen. Die Geheimnisse liegen im vorhandenen Tresor. Der Filter „Verbunden“ beruht auf der letzten erfolgreichen Prüfung. Eine erneute Prüfung erfolgt über „Verwalten“. Der Verbindungsdialog erklärt die Grenzen. Diese Prüfungen synchronisieren keine Tickets oder Dokumente und starten keine Workflows.

| Dienst | Zugang und Leseprüfung |
|---|---|
| Linear | Persönlicher API-Key, GraphQL-Abfrage des angemeldeten Benutzers |
| Sentry | Token für die Liste der Organisationen auf sentry.io |
| n8n Cloud | Subdomain und API-Schlüssel, Liste mit höchstens einem Workflow |
| Google Drive | Zeitlich begrenztes OAuth-Zugriffstoken, Identität über die Drive-API. Keine automatische Erneuerung |
| Notion | Integrationstoken, Identität des Bots |
| Jira Cloud | Atlassian-Subdomain, E-Mail und API-Token, eigenes Profil |

## Technische Hinweise

`GET /api/workspace` liest aus sichtbaren, aktiven Projekten. Offene Rückfragen und Ergebniszusammenfassungen können einen Auszug von bis zu 160 Zeichen liefern. Kartenbeschreibungen, Prompts und vollständige Protokolle bleiben außerhalb der Übersicht. `POST /api/cards/:id/pull-request/accept` prüft URL, Commit, Zielbranch und Checkstatus. Es ist keine Datenbankmigration nötig.

`e2e/workspace.spec.ts` prüft Desktop und Mobil mit einer lokalen Datenbank und simuliertem GitHub. Nach dem Web-Build erzeugt `node scripts/compare-workspace.mjs /pfad/Runlane.html` aus dem freigegebenen lokalen HTML und der gebauten App einen reproduzierbaren Bildvergleich unter `test-results/comparison`. Für ein eigenes Chromium kann `CHROMIUM_PATH` gesetzt werden. Der Vergleich benutzt feste Beispieldaten, Uhrzeit und eine aus dem Beispiel gerenderte Grafik als Testdatei. Er protokolliert unterschiedliche Pixel und die maximale Positions- oder Größenabweichung der ausgewählten Elemente in CSS-Pixeln. Ein erfolgreicher Geometrietest erlaubt bis zu einem CSS-Pixel Abweichung. Er belegt keine vollständige Pixelidentität.
