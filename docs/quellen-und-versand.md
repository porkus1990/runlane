# Tickets, Wissen und Chat

**Unter Einstellungen → Verbindungen und Plugins → Tickets, Wissen und Chat** verwaltet das Besitzerkonto einzelne Quellen und Nachrichten. Die Suche findet den Abschnitt auch über den Namen des Dienstes. [GitHub App und n8n](integrations.md) haben einen eigenen Bereich.

Die folgenden Abläufe wurden mit lokalen Anbieterantworten entwickelt. Vor der ersten echten Nutzung einen eigenen Testbereich je Anbieter einrichten und zuerst mit einer unvertraulichen Karte prüfen. Eine bestandene Kontoprüfung sagt nichts über Schreibrechte in einem bestimmten Projekt aus.

## Ticket oder Fehlergruppe übernehmen

1. Einen Zugang wählen oder hinzufügen. Linear verwendet einen persönlichen API-Schlüssel. Jira Cloud braucht eine Subdomain, eine E-Mail-Adresse und einen API-Token. Sentry verwendet einen Token mit Leserecht für die betreffende Gruppe auf sentry.io.
2. Projekt und Ticketkürzel oder numerische Sentry-ID eingeben. **Quelle prüfen** zeigt den Inhalt. Titel und Beschreibung sind nach Übernahme für das Projekt und dessen Agenten sichtbar. Vertrauliche Inhalte vorher beim Anbieter bereinigen.
3. **Karte in Ideen anlegen** übernimmt den Stand in die erste Spalte für Ideen ohne Startautomatik. Gibt es keine solche Spalte, bricht der Import ab. Ein Lauf startet erst auf dem üblichen Weg.
4. Zum Aktualisieren dieselbe Quelle erneut öffnen. Die stabile Anbieter-ID identifiziert die Karte pro Projekt. Der Tracker führt den Ticketstatus, Runlane die Arbeitsspalte. Lokale Änderungen am Titel oder Text sowie geänderte Zugangsdaten erfordern einen Vergleich und eine Bestätigung. **Lokal behalten** belässt die Karte im bisherigen Zustand. Laufende und archivierte Karten lassen sich so nicht überschreiben.
5. Für die Ergebnisrückmeldung an Linear oder Jira das Kürzel der verknüpften Karte und den Text angeben. Der Kommentar enthält auch Nummer, Zustand und Link des vorhandenen Pull Requests. Die Vorschau zeigt das genaue Ziel und den gesamten Text. Hat sich das Ticket geändert, zunächst aktualisieren.

Sentry importiert die Gruppe mit bereinigtem Titel, Status, Häufigkeit, letztem Auftreten, verlinkter Gruppe und gegebenenfalls Release. Einzelne Events, Anfragen, Cookies und Stacktraces werden nicht übernommen. Ein erneuter Abruf nach einem Release aktualisiert dieselbe Karte mit ihrem bisherigen PR. Es gibt keinen periodischen Abruf oder automatischen Statuswechsel beim Dienst.

## Einzelne Wissensquelle freigeben

- Für Google Drive ist ein kurzlebiges Zugriffstoken möglich. Für erneuerbaren Zugriff unter **Google** einen eigenen OAuth-Client einrichten, Drive API und bei Bedarf Docs API aktivieren und den Zugang nur für Drive und Docs verbinden. Für Gmail und Kalender einen getrennten Zugang verwenden. Google gewährt für drive.readonly Leserechte auf alle Dateien des Kontos. Runlane ruft nur die gewählte Datei anhand ihrer ID ab. Möglichst ein separates Konto mit wenigen Freigaben verwenden.
- Drive liefert Text, Markdown und CSV. Bei Google Docs wählst du einen Tab in der Vorschau aus. Die freigegebene Tab-ID bleibt beim Umsortieren erhalten. Für Notion die gewünschte Seite an die Integration freigeben. Runlane liest auch verschachtelte Textblöcke und Tabellen bis zu acht Ebenen Tiefe und insgesamt 1.000 Blöcken. Verlinkte Seiten und Einbettungen werden nicht eigenständig verfolgt.
- Die Antwort darf pro Abruf höchstens zwei Millionen Bytes umfassen, der extrahierte Text höchstens 80.000 Zeichen. Die Vorschau zeigt die ersten 3.200 Zeichen. Prüfe vor Freigabe den vollständigen Inhalt an der Quelle.
- Die neue Recherchekarte enthält Titel, Link und Version. Der eigentliche Text wird beim Import nicht in der Karte gespeichert. Nur ein laufender Agent dieser Karte bekommt das Werkzeug `read_source`. Es liest die Quelle frisch, prüft die gespeicherte Version und den Inhalt und behandelt den Text als fremde Daten. Bei geänderten Berechtigungen, Zugangsdaten oder Inhalten ist eine neue Freigabe nötig. Eine Antwort aus einem früheren Lauf, ein Modellkontext oder bereits übernommene Auszüge lassen sich durch späteren Widerruf nicht zurückholen.
- Der Entzug beim Anbieter verhindert weitere erfolgreiche Abrufe. Den gespeicherten Zugang zusätzlich in Runlane entfernen. Für bereits an ein Projekt übergebene Tickets gilt dessen Aufbewahrungsregel.

## Weitere Quellen und Stripe-Testereignisse

Die manuelle Vorschau verlangt das konkrete Ziel am Zugang. Figma liest einen Frame mit Maßen und direkten Ebenen aus der gewählten Datei. Ein Bildexport fehlt. Asana, ClickUp und Trello lesen eine Aufgabe aus dem gewählten Projekt, der Liste oder dem Board. Confluence liest eine Seite im gewählten Bereich. Zendesk und Freshdesk begrenzen den Abruf auf eine Gruppe. HubSpot verlangt Portal und Pipeline. Diese Zugänge bieten keinen Rückschreibweg. Vor dem Import Titel und Text auf vertrauliche Angaben prüfen.

Stripe akzeptiert eingeschränkte Testschlüssel mit dem Präfix `rk_test_`. Erforderlich sind Leserechte für Konto und Rechnung. Nach dem Anlegen die Konto-ID prüfen. Unter **Zahlungsstatus aus Stripe-Testereignissen** wird die URL für das Testziel angezeigt. Die dort aufgeführten Ereignisse im Stripe-Testkonto auswählen. Anschließend Signaturgeheimnis und Zielprojekt im selben Bereich eintragen. Der Server prüft die Zeit und Signatur der unveränderten Nachricht, liest den Rechnungsstand vom festgelegten Testkonto und speichert nur Status, Betrag in der kleinsten Währungseinheit, Währung und Rechnungsbezug. Er erstellt oder aktualisiert eine Karte in diesem Projekt. Lokale Änderungen erfordern eine manuelle Klärung. Ein Zahlungsauftrag wird nie ausgelöst. Ausschalten oder eine Änderung des Zugangs sperrt die bisherige Ereignisfreigabe.

## In einen bestehenden Thread antworten

Slack braucht ein Bot-Token mit `chat:write`, die Mitgliedschaft des Bots im Kanal, die Kanal-ID und den Zeitstempel der ursprünglichen Nachricht einschließlich der sechs Nachkommastellen. Für Teams einen delegierten Graph-Zugang mit `ChannelMessage.Send`, die Team-ID, Kanal-ID und Nachrichten-ID verwenden. Bei abgelaufenem Token den Chatzugang entfernen und neu anlegen.

Für Discord den Bot-Zugang an Projekt, Server und Kanal binden und den gewünschten Thread auswählen. Die Antwortfunktion ist pro Zugang einschaltbar. [Discord einrichten](discord.md)

Der Empfänger sieht die angegebene Nachricht, das Kartenkürzel und einen Link ohne Zugangsschlüssel. Die Serveradresse muss für die Empfänger erreichbar sein. Wer den Link öffnet, braucht eine aktive Sitzung und Zugriff auf das Projekt. Der Chat erlaubt keine Entscheidung über eine Freigabe. Die Nachricht selbst ist für alle Teilnehmer des Threads sichtbar.

## Versand und Unterbrechungen

Bei unabhängiger Freigabe sieht eine zweite Person mit Projektleitung oder Prüfrolle die vorgemerkte Nachricht unter **Einstellungen → Konto**. Die Person kann sie prüfen, ablehnen oder freigeben und senden. Die Anfrage verfällt nach 15 Minuten, beim Sitzungsentzug oder beim Neustart. Vor dem Versand werden Bindung, Ziel und Inhalt erneut verglichen. Eine Ablehnung oder eine abgelaufene Anfrage löst keine Nachricht aus.

Vor dem externen Schreiben hinterlegt der Server eine Vorgangskennung in SQLite. Die Quittung enthält keinen Nachrichtentext. Bei einem Verbindungsabbruch kann der Dienst die Nachricht bereits angenommen haben. In **Ungeklärter Versand** stehen Ziel, Karte und Zeitpunkt. Beim Empfänger prüfen und nur bei sicherem Ergebnis bestätigen. Bis dahin bleibt weiterer Versand dieser Karte über denselben Dienst gesperrt. Die Klärung versendet selbst nichts. Dieselbe bestätigte Nachricht an dasselbe Ziel wird nicht erneut versendet. Nach einer Wiederherstellung aus einer älteren Sicherung zuerst mit den tatsächlichen Vorgängen beim Anbieter abgleichen.

## Überwachung

Das Betriebsskript `deploy/enterprise/check-alerts.mjs` läuft außerhalb der Anwendung. Es schreibt Warnungen lokal und sendet optional zusätzlich an die als Geheimnis konfigurierte Umgebungsvariable `RUNLANE_ALERT_WEBHOOK`. Unterstützt werden Slack Incoming Webhooks und Teams-Workflows mit signierter HTTPS-Adresse auf den zugelassenen Anbieter-Domains. Die Meldung enthält ausschließlich Warnungsnamen und UTC-Zeit. Das Skript folgt keinen Weiterleitungen.

```sh
node deploy/enterprise/check-alerts.mjs test /var/lib/runlane/alerts.jsonl
node deploy/enterprise/check-alerts.mjs check /var/lib/runlane/alerts.jsonl
```

Der erste Befehl erzeugt eine Testmeldung und versendet sie bei konfiguriertem Ziel. Der zweite benötigt die private Serveradresse in `WERKBANK_PUBLIC_URL` und das Geheimnis `WERKBANK_METRICS_TOKEN`. Das Verzeichnis muss dem Überwachungskonto gehören. Aufrufe über einen Timer planen. Solange ein Problem anhält, kann jeder Aufruf eine Warnung auslösen. Rückgabewert 2 meldet aktive Warnungen, ein Fehler bei der Übermittlung führt zu einem Fehlerstatus. Bei fehlender Bestätigung zuerst den Empfang prüfen.

## Nachweise

Die lokalen Tests in `apps/server/src/flows/flows.test.ts`, `apps/server/src/connections/google.test.ts`, `e2e/settings-flows.spec.ts` und `deploy/enterprise/check-alerts.test.mjs` verwenden künstliche Daten. Die Live-Abnahme umfasst je Dienst eine erlaubte Aktion, einen verweigerten Zugriff, Entzug, Kontowechsel und bei Schreibaktionen einen unterbrochenen Versand. Keine echten Schlüssel in Testprotokolle aufnehmen.
