# Der Runlane-Arbeitsbereich

Die [Gesamtanalyse](gesamtanalyse.md) vergleicht den Arbeitsbereich mit der ersten Produktprüfung. Sie enthält die Ergebnisse des Bildvergleichs, die Grenzen der Integrationen und die noch offenen Abnahmetests.

Die [Live-Prüfung der 38 Ansichten](abnahme-live.md) enthält den Vergleich der angemeldeten App mit den interaktiven Vorlagen für Desktop und Smartphone.

[Alle Seiten und Werkzeuge mit Bildern](arbeitsbereich-ansichten.md) zeigt den vollständigen Ticketeditor, das Projektboard und die Einstellungen.

## Von der Übersicht zur Entscheidung

Die **Übersicht** zeigt offene Entscheidungen, laufende Aufträge und die Warteschlange. Die Schaltfläche „Braucht dich“ blendet Prüfungen aus, wenn du dich auf Rückfragen und Hindernisse konzentrieren möchtest. Im **Posteingang** öffnest du die Aufgabe oder eine ausstehende Freigabe. Die Aufgabenkennung und „Auftragsdetails“ führen zum vollständigen Karteneditor. Die Zahl in der Navigation zählt Karten.

„Neue Aufgabe“ legt einen Entwurf ohne Startautomatik im gefilterten Board ab. Weitere Aufgabentypen wählst du im Karteneditor. Über das Konto erreichst du Freigaben, Hilfe, Sprache und Abmeldung. Als Besitzer findest du dort auch Import, Einrichtung, Systemdiagnose und Laufverlauf. Über die globale Suche erreichst du die für dich verfügbaren Bereiche. „Demo zurücksetzen“ öffnet eine neue, getrennte Simulation. Gespeicherte Projekte bleiben unverändert.

Das **Board** fasst die sichtbaren Projekte zusammen. Wähle im Projektfilter ein Projekt aus. Der Filter bleibt in der URL erhalten. Öffne eine Karte, ändere sie und schließe sie, um zur Auswahl zurückzukehren. Bei gesetztem Filter führen der Titel „Board“ und der Eintrag „Projektboard“ im Kontomenü zum Projektboard. Dort kannst du direkt zwischen Aufgabenplanung und Projektwissen wechseln. Die benutzerdefinierten Spalten, Regeln und Drag-and-drop-Funktionen findest du im jeweiligen Projekt.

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

Fehlt ein Bild, erklärt die Seite den Grund für die Codeansicht. **Diff** zeigt die Änderungen. Über die PR-Nummer unter der Vorschau erreichst du das Kommentarfeld, den Pull Request auf GitHub und den lokalen Screenshot-Vergleich. Die ausgewählten Bilder bleiben im Browser und werden beim Schließen verworfen. GitHub kann große Änderungen kürzen.

- **Auf GitHub kommentieren** veröffentlicht den eingegebenen Kommentar am Pull Request.
- **Nachbesserung anfordern** übernimmt offene Punkte als editierbaren Entwurf. Vor dem Start prüft Runlane, ob der letzte erfolgreiche Lauf und der aktuelle Pull Request noch zum geprüften Commit gehören.
- **Abnehmen** verschiebt die Karte nach Bestätigung in eine Abschlussspalte ohne Startautomatik. Dabei prüft der Server den Pull Request, Commit, Zielbranch und Checkstatus erneut. Offene oder fehlgeschlagene Checks und laufende Aufträge verhindern die Abnahme. Der Pull Request bleibt offen.
- **Mergen** ist eine gesonderte Aktion mit eigener Bestätigung.

Abnahme und Merge sind dem Besitzerkonto vorbehalten. Die bestehenden Projektrollen für Einsicht und Kommentare gelten weiterhin.

## Integrationen

Öffne **Einstellungen** über die Seitenleiste oder das mobile Menü. Als Besitzer kannst du direkt zu **Integrationen** oder **Agenten und Limits** wechseln. **Alle Einstellungen** öffnet die vollständige Seite mit den für dein Konto verfügbaren Funktionen.

Die fünf Bereiche unter **Alle Einstellungen** lassen sich nach Dienst, Funktion und Überschrift durchsuchen. Filtern erhält angefangene Formulare. Im Posteingang können Mitglieder die Liste auf Vorgänge beschränken, die sie mit ihrer Rolle bearbeiten dürfen.

[GitHub App und n8n](integrations.md) und [Tickets, Wissen und Chat](quellen-und-versand.md) erklären die Einrichtung, erlaubte Aktionen, Freigaben und den Widerruf.

Die neun Karten entsprechen dem Entwurf. GitHub, Gmail und Google Kalender nutzen die bestehenden Zugänge. Für die beiden Google-Dienste sind ein aktiviertes Plugin und die erforderlichen OAuth-Berechtigungen nötig. GitLab, Gitea oder Forgejo, Anthropic, OpenAI und zusätzliche Plugins bleiben in den Einstellungen erreichbar.

Bei GitHub, Gmail und Google Kalender zeigt **Zugang verwalten** die Konten und Prüfoptionen im Dialog. Bei Google gilt die Deaktivierung nur für das gewählte Plugin. Das Konto bleibt für weitere Dienste erhalten.

Das Besitzerkonto kann sechs weitere Zugänge im jeweiligen Dialog anlegen, prüfen und löschen. Für einen Wechsel der Jira-E-Mail oder der Jira- beziehungsweise n8n-Subdomain muss der Zugangsschlüssel erneut eingegeben werden. Die Geheimnisse liegen im vorhandenen Tresor. Der Filter „Verbunden“ beruht auf der letzten erfolgreichen Prüfung. Eine erneute Prüfung erfolgt über „Verwalten“. Der Verbindungsdialog erklärt die Grenzen. Diese Prüfungen synchronisieren keine Tickets oder Dokumente und starten keine Workflows.

| Dienst | Zugang und Leseprüfung |
|---|---|
| Linear | Persönlicher API-Key, GraphQL-Abfrage des angemeldeten Benutzers |
| Sentry | Token für die Liste der Organisationen auf sentry.io |
| n8n Cloud | Subdomain und API-Schlüssel, Liste mit höchstens einem Workflow |
| Google Drive | Zeitlich begrenztes OAuth-Zugriffstoken, Identität über die Drive-API. Alternativ eigener OAuth-Zugang mit Erneuerung |
| Notion | Integrationstoken, Identität des Bots |
| Jira Cloud | Atlassian-Subdomain, E-Mail und API-Token, eigenes Profil |

## Technische Hinweise

`GET /api/workspace` liest aus sichtbaren, aktiven Projekten. Offene Rückfragen und Ergebniszusammenfassungen können einen Auszug von bis zu 160 Zeichen liefern. Für kompakte Listen kann die Web-App bis zu 1.000 Einträge je Seite anfordern. Die Voreinstellung der API bleibt 500. Kartenbeschreibungen, Prompts und vollständige Protokolle bleiben außerhalb der Übersicht. `POST /api/cards/:id/pull-request/accept` prüft URL, Commit, Zielbranch und Checkstatus. Es ist keine Datenbankmigration nötig.

`e2e/workspace.spec.ts` prüft Desktop und Mobil mit einer lokalen Datenbank und simuliertem GitHub. Die [Anleitung zum Bildvergleich](reference/README.md) beschreibt den strengen Vergleich mit HTML und PDF sowie die weiterhin offenen Dialogvergleiche.

## Warten, Wiederholen und Abgleichen

Eine eingereihte Aufgabe zeigt Pause, erschöpftes Tagesbudget, fehlende Runner oder belegte Kapazität an. Die Einstellung der Spalte bestimmt weiterhin, ob die Startautomatik alle Pflichtfelder verlangt. Der manuelle Start prüft sie immer.

Für externe Plugin-Aktionen im Server-Gateway speichert Runlane vor dem Aufruf eine Vorgangs-ID. Bei fehlender Bestätigung bleibt die Karte für einen neuen Versuch gesperrt. Prüfe im Zielsystem zuerst die tatsächliche Wirkung. Als Besitzer kannst du den Vorgang in der Aufgabe als **Ausgeführt** oder **Nicht ausgeführt** bestätigen. Im Zweifel offen lassen. Die Bestätigung startet keinen Lauf. Gleiche bestätigte Aufrufe bleiben innerhalb der Versuchskette gesperrt. Nach einem fehlgeschlagenen oder unterbrochenen echten CLI-Lauf verlangt Runlane ebenfalls einen Abgleich, auch wenn der Runner den Prozessabbruch bestätigt hat. Einzelne Shell-Befehle und Git-Pushes außerhalb des Gateways können nicht automatisch rekonstruiert werden.

## Prüfregeln pro Projekt

Ohne ausdrückliche Ausnahme im Projekt blockieren fehlende GitHub-Checks sowohl Abnahme als auch Merge. Das gilt auch für vorhandene Projekte. Laufende und fehlgeschlagene Checks blockieren in beiden Einstellungen. Änderungen der Regel werden protokolliert. Die Prüfung umfasst den von GitHub zurückgemeldeten Checkstatus. Branch-Schutz und verbindliche CI-Regeln im Repository bleiben wichtig.

Runlane zeigt Tests eines erfolgreichen Laufs im Prüfbericht nur bei passender PR-URL und Commit-ID. Der konfigurierte Runner-Befehl liefert das Testergebnis. Ändern sich zwischen Ansicht und Abnahme die Akzeptanzkriterien, muss die Ansicht aktualisiert werden. Für Screenshots mit gebrochenen CSS-Abmessungen kann die PR-Beschreibung eine Zeile wie `Runlane-Preview-Size: 324x212.78125` enthalten. Die tatsächliche Bildgröße hat Vorrang, wenn das Seitenverhältnis nicht passt.
