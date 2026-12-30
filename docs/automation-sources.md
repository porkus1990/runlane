# Quellen und Ausführungsrechte

Der Import eines Tickets erzeugt keinen Auftrag. Ein Konto, eine Projektzuordnung, eine Beschriftung, der Text einer Nachricht oder eine ähnliche Überschrift reichen dafür nicht aus. Nur ein Eigentümer kann über die Projektregel und die zusätzliche Freigabe für eine konkrete Sentry-Gruppe einen automatischen Folgeauftrag erlauben.

## Eine behobene Sentry-Gruppe beobachten

1. Unter **Integrationen** eine Sentry-Verbindung für die erlaubte Organisation und das Sentry-Projekt anlegen und genau diesem Runlane-Projekt zuordnen. Der bestehende [Einzelimport](sentry.md) bleibt verfügbar.
2. In der Automatisierung des Projekts eine Regel mit Repository, leerem oder positivem Budget, zugelassenen Quellen und Modus PR oder Auto speichern. Das Projekt braucht eine Backlog-Spalte ohne Startauslöser.
3. Unter **Sentry-Regressionen** die Verbindung und numerische Gruppen-ID wählen. Die genaue Version mit der ausgelieferten Korrektur und den Zeitpunkt der Auslieferung bestätigen. Diese Angabe kommt vom Eigentümer. Runlane vergleicht Sentrys letzte Release-Version damit. Die Auslieferung selbst wird hier nicht unabhängig geprüft.
4. Bei Bedarf den genauen Namen einer CI-Prüfung angeben. Ohne diese Angabe erfordert die Abnahme der erzeugten Kriterien eine Person. Bestätigen, dass ein Auftrag Kosten verursachen kann.
5. Die erste Abfrage setzt nur den Ausgangsstand. Pro Projekt sind bis zu 20 Gruppen möglich. Frühestens alle fünf Minuten liest der Server die aktuellen Metadaten einer aktiven Gruppe mit ihrem gebundenen Zugang. Er beachtet Wartezeiten des Anbieters.

Runlane prüft Projekt-ID, Projektkürzel, Gruppe, Release und Zeit. Ein neuer Fehler muss nach Aktivierung, Auslieferung, letzter Sichtung und letzter globaler Pause aufgetreten und jünger als 24 Stunden sein. Zulässig sind der Wechsel von erledigt zu offen und eine neu erkannte Regression bei offener Gruppe. Eine steigende Anzahl allein reicht nicht. Historische Meldungen, ein anderes Release und Wiederholungen starten keinen Auftrag.

Pro Projekt, Organisation, Sentry-Projekt, Gruppe und Version ist höchstens ein Folgeauftrag erlaubt. Der Server verknüpft die neue Karte mit einem vorhandenen Einzelimport derselben Gruppe über die Quell-ID. Er übernimmt weder Stacktraces und Meldungstext noch Anweisungen aus Sentry in den Arbeitsauftrag. Die Aufgabe enthält die Gruppennummer und einen festen Auftrag zum lokalen Reproduzieren und Testen. Bei unzureichendem Projektwissen ist eine Rückfrage nötig. Projektgrenzen, Abnahme, Budgets, Runner und Freigaben gelten weiter. Ein gesperrter Auftrag bleibt als Karte zur Prüfung erhalten.

**Freigabe entziehen** stoppt die Überwachung und sperrt ausstehende Starts auf dieser Grundlage. Bereits laufende Prozesse bei Bedarf separat abbrechen. Bei einem Wechsel von Schlüssel, Ziel, Projektvorgaben oder Regelversion die alte Freigabe entziehen und neu einrichten. Für eine bereits beauftragte Version bleibt der Schutz gegen Wiederholung erhalten. Für die nächste ausgelieferte Korrektur eine neue Version bestätigen.

## Server und Abgleich

- `GET` und `POST /api/projects/:id/automation/sentry` lesen die Watchliste oder richten eine Überwachung ein. `DELETE /api/projects/:id/automation/sentry/:watchId` entzieht sie. Alle drei Wege erfordern die Sitzung eines Eigentümers.
- Die Prüfung vor und nach dem Abruf verhindert, dass eine verspätete Antwort eine zwischenzeitlich entzogene Freigabe verwendet. Karte, Quellbeleg und Auftrag entstehen in derselben Transaktion.
- Bei führendem Runlane-Board erscheinen abweichende Quelldaten als Hinweise. Eine verschwundene Quelle oder offene Konflikte zu inhaltlichen Feldern verhindern die automatische Weiterarbeit. Eine abweichende Priorität allein ändert den Auftrag nicht.
- Vor jeder Rückmeldung im Zwei-Wege-Abgleich prüft der Server Richtung, aktive Quelle, Zuordnung, freigegebenes Projekt und Verbindung. Der Abgleich verwendet gespeicherte Quellstände und behandelt eigene Echos als bereits bekannt. Nicht darstellbare Zustände und ausstehende Rückmeldungen bleiben im Abgleich sichtbar. Siehe auch [Quellen und Versand](quellen-und-versand.md).
- Der GitHub-Abgleich erkennt die Kombination aus Runlane-Projekt, Repository und Issue-Nummer. Der Dateiimport verwendet zusätzlich Quelle, Board und externe Karten-ID. Karten mit identischen Titeln bleiben getrennt. Eine bloße Erwähnung einer Issue-Nummer im Cockpit-Text erzeugt keine neue Zuordnung.
- Ein eingehender Webhook ist nur als signierter Entwurf zulässig. Der Zeitstempel darf höchstens fünf Minuten abweichen. Runlane merkt sich dieselbe Ereignis-ID pro Endpunkt für 180 Tage. Eine Wiederholung mit verändertem Inhalt wird zurückgewiesen.

## Cockpit und Issues zuordnen

Beim Einlesen von Git-Dateien wird im strukturierten Feld `source` eine einzelne vollständige HTTPS-Adresse ausgewertet. Für GitHub Issues gehören Eigentümer, Repository und Nummer zusammen. Jira Cloud und Linear brauchen den Mandanten beziehungsweise Arbeitsbereich und den Issue-Schlüssel. Bei Sentry zählen Organisation und numerische Gruppe. Ziel und Beleg müssen im selben Runlane-Projekt liegen. Ein Beispiel für eine Cockpit-Karte ist `{"id":"a-1","source":"https://github.com/acme/demo/issues/42"}`.

Der lokale Index übernimmt vorhandene bestätigte Issue-Verweise in Gruppen zu 100. Beim nächsten Abgleich ergänzt der Dateiimport die strukturierten Belege. Ein einzelner eindeutiger Ursprung wird in den beteiligten Tickets unter **Weitere Quellen** angezeigt. Die Karten behalten ihre getrennte Historie und ihre jeweilige Schreibberechtigung. Die Automatik sperrt einen zweiten Auftrag, solange ein zugeordneter Auftrag läuft oder bereits abgeschlossen ist. Bei mehreren möglichen Ursprüngen bleibt die Zuordnung offen. Freitext, Titelähnlichkeit, weiterleitende Links und URLs in der Beschreibung genügen nicht.

## Kriterien und Modellvorschläge

- In **Projektwissen** eine manuelle, verbindliche Anforderung mit Projekt-Sichtbarkeit unter dem exakten Titel `Runlane: code`, `Runlane: research` oder `Runlane: action` erstellen. Ein Eigentümer bestätigt sie. Pro Zeile steht ein prüfbarer Punkt, etwa `- [ ] [ci:build]`.
- Bei einem ausdrücklich beauftragten Ticket ergänzt Runlane eine fehlende Checkliste aus der gültigen Vorlage. Änderungen an deren bestätigter Version entwerten die bisherige Freigabe. Bereits angegebene Kriterien bleiben erhalten. Widersprüche erzeugen eine einzelne Frage im Auftrag. Eine fehlende Erlaubnis oder eine ausdrücklich als offen markierte Produktentscheidung erfordert eine Person.
- **Fehlende Angaben durch einen Agenten vorschlagen lassen** ist optional. Bei einem direkt beauftragten Code-Ticket ohne Kriterien kann der gewählte Agent einen eigenen, schreibgeschützten Bericht erstellen. Er braucht ein freigegebenes Budget und Unterstützung für das eingeschränkte Profil ohne Shell. Bei kostenpflichtigen Läufen ist zusätzlich das strikte Projektbudget erforderlich. Die Obergrenze ist das kleinere Limit aus einem Zehntel des Auftragsbudgets und der Kostenobergrenze der Karte. Die Reservierung zählt zum ursprünglichen Auftrag.
- Der strukturierte Bericht schlägt Kriterien vor und nennt Annahmen. Runlane validiert Typ, Ziel und Fähigkeiten gegen den freigegebenen Rahmen. Modellantworten können keine Freigabe, Änderung des Ziels oder ein positives Prüfergebnis erteilen. Prüfe den Vorschlag im Ticket, trage übernommene Kriterien ein und bestätige den aktualisierten Auftrag.

## Rückmeldung bei bestätigtem Abschluss

Im Projekt ist **Abschluss an das ursprüngliche Issue melden** zunächst aus. Bei Freigabe kann Runlane einen festen Kommentar mit der Runlane-Referenz und der Abschlussmeldung in Jira Cloud oder Linear schreiben. Der Kommentar enthält keine Titel, Beschreibungen, Agentenausgaben oder PR-Adressen. Andere Nachrichtenziele oder der Azure-Abgleich mit eigenem Build-Nachweis bleiben getrennte Aktionen.

Der Server speichert die Rückmeldung gemeinsam mit dem abgeschlossenen Auftrag. Vor der Zustellung prüft er Eigentümer, Projekt, Regelversion, Ziel und aktuellen Inhalt des Issues erneut. Ein unabhängiger Freigabevorbehalt, ein Zielwechsel, eine Pause oder eine ältere Fassung sperrt die Zustellung. Nach einem vorübergehenden Lesefehler sind höchstens zwei erneute Leseversuche vorgesehen. Bei unbekannter Schreibwirkung bleibt die Rückmeldung bis zur Klärung offen. In Jira kann ein hinterlegter Beleg die Zustellung bestätigen. Bereits bestätigte Vorgänge lösen beim erneuten Einlesen keine zweite Zustellung aus.

Beim Zwei-Wege-Abgleich zeigen die Tickets gesperrte oder ausstehende Rückmeldungen und nicht unterstützte Spalten getrennt an. Bei allen übrigen Anbindungen gelten die Grenzen der jeweiligen Aktion. Die Spalte **Möglicher Ausgang** in der Matrix beschreibt auch persönlich freizugebende Aktionen.

## Lokale Nachweise

Die Tests in `apps/server/src/automation/classification.test.ts`, `feedback.test.ts`, `sources.test.ts` und `apps/server/src/sync/connectors/git-files/cockpit-profile.test.ts` verwenden ausschließlich lokale Testdaten. Die Fehlerfolgen prüfen unter anderem doppelte Abschlüsse, gespeicherte Kommentare mit verlorener Antwort, Widerrufe während des Lesens, veraltete Zielstände und vertauschte Quellmeldungen. Die Jira-Tests öffnen kopierte Datenbanken vor dem Versand, nach dem Antwortverlust und nach der Klärung erneut. Ein Live-Nachweis beim Anbieter bleibt ausstehend.

## Matrix der 38 Verbindungen

Die Spalten für Eingang und Ausgang beschreiben die Adapter im [Katalog](../packages/shared/src/connector-catalog.ts). Jede Aktion benötigt die jeweils gültige Berechtigung und Zielbindung. Die Tabelle erteilt keine Rechte. Für den neuen automatischen Folgeauftrag ist allein K09 als Eingang freigabefähig. Ein Merge verlangt eine gesonderte Regel. Alle Live-Nachweise V01 bis V38 sind offen. Die letzte Spalte nennt den erforderlichen Abnahmetest.

| Paket | Verbindung | Eingang | Möglicher Ausgang | Bedingung | Offener Live-Nachweis |
| --- | --- | --- | --- | --- | --- |
| K01 | GitHub App | Lesen, Ereignisse | Veröffentlichen | Nur gebundenes Repository und geschütztes Ziel. Merge separat erlauben. | V01 · Falscher Zielzweig oder neuer Commit stoppt die Freigabe. |
| K02 | GitLab | Lesen | Veröffentlichen | Zunächst lesen. Schreibzugriff erfordert eigenen Nachweis je Instanz. | V02 · Geänderte Zielrevision entwertet den Bericht. |
| K03 | Gitea | Lesen | Veröffentlichen | Server und Repository fest binden. Keine GitHub-Rechte übertragen. | V03 · Identische Nummer auf anderem Server bleibt getrennt. |
| K04 | Forgejo | Lesen | Veröffentlichen | Versionsabhängige Fähigkeiten vor jedem Schreibweg belegen. | V04 · Fehlende Prüfdaten ergeben keine Freigabe. |
| K05 | n8n Cloud | Ereignisse | Webhook | Nur festes Ziel, bekannte Ereignisse und erlaubte Felder. | V05 · Doppelter Aufruf erzeugt genau eine Beauftragung. |
| K06 | Allgemeine Webhooks | Signierte Entwürfe | Nur an das Ziel aus K05 | Nur geprüfte, frische Ereignisse. Keine Ausführung durch Freitext. | V06 · Alte oder manipulierte Zustellung bleibt wirkungslos. |
| K07 | Linear | Lesen | Kommentar | Zustände pro Team zuordnen. Rückmeldung getrennt erlauben. | V07 · Gleichnamige Tickets in verschiedenen Teams bleiben getrennt. |
| K08 | Jira Cloud | Lesen | Kommentar | Nur gültige Projektübergänge nach bestätigter Schreibfähigkeit. | V08 · Ein gesperrter Übergang bleibt beim Anbieter unverändert. |
| K09 | Sentry | Lesen | — | Nur geprüfte Gruppenmetadaten. Keine Rohdaten oder automatische Entwarnung. | V09 · Zwei Ereignisse einer Gruppe erzeugen eine Karte. |
| K10 | Gmail | Lesen | Nachricht | Senden nur für freigegebene Aktion, Empfänger und Fassung. | V10 · Ungewisser Versand führt zu keinem zweiten Versand. |
| K11 | Google Kalender | Lesen | Termin | Einladungen und Änderungen getrennt freigeben. | V11 · Zeitzonenwechsel verschiebt keine Aufgabe doppelt. |
| K12 | Google Drive | Lesen | — | Nur ausgewählte Dateien und Versionen. | V12 · Nach Entzug der Freigabe keine neue Verwendung. |
| K13 | Google Docs | Lesen | — | Überarbeitung erfordert erneuten Abgleich. Schreiben bleibt gesperrt. | V13 · Geänderter Absatz entwertet seine bisherige Freigabe. |
| K14 | Notion | Lesen | — | Nur freigegebene Bereiche. Keine Anweisung aus Seitentext ausführen. | V14 · Ein privater Unterbereich bleibt ausgeschlossen. |
| K15 | Slack | — | Nachricht | Freigabe nur in authentifizierter Runlane-Sitzung. Ziel fest binden. | V15 · Kopierte Nachricht erteilt keine Freigabe. |
| K16 | Microsoft Teams | — | Nachricht | Mandant und Thread binden. Personenrechte beim Öffnen neu prüfen. | V16 · Ein fremder Mandant erhält keine Details. |
| K17 | Figma | Lesen | — | Nur erlaubte Dateiversion und Auswahl. Keine Designänderung. | V17 · Bild einer älteren Fassung zählt nicht. |
| K18 | Microsoft Graph | Lesen | — | Je Ressource den nötigen Umfang einzeln prüfen. | V18 · Anmeldung allein berechtigt nicht zum Lesen von Mails. |
| K19 | Outlook Mail | Lesen | Nachricht | Versand als eigene Aktion mit geprüftem Ziel. | V19 · Zieländerung entwertet die Bestätigung. |
| K20 | Outlook Kalender | Lesen | Termin | Einladungen nicht aus einer Frist erzeugen. | V20 · Absage löscht keinen Auftrag. |
| K21 | OneDrive | Lesen | — | Zugriff und Dateiversion vor Übergabe prüfen. | V21 · Eine gelöschte Freigabe stoppt den Abruf. |
| K22 | SharePoint | Lesen | — | Nur lesender Zugriff im genehmigten Bereich. | V22 · Andere Website wird abgewiesen. |
| K23 | Docker und weitere Deployment-Plattformen | — | — | Umgebung und Artefakt binden. Keine freie Befehlsausführung. | V23 · Falsche Image-Version bleibt gesperrt. |
| K24 | Vercel | — | — | Produktion separat freigeben. Vorschau bleibt privat. | V24 · Alte URL liefert keinen gültigen Nachweis. |
| K25 | Coolify | — | — | Neuveröffentlichung und Rücknahme separat erlauben. | V25 · Falsche Umgebung löst kein Release aus. |
| K26 | Azure DevOps | Lesen | Kommentar | Getrennte Rechte je Funktion und Organisation prüfen. | V26 · Leseberechtigung ermöglicht keinen Pipeline-Start. |
| K27 | Confluence | Lesen | — | Nur bestätigte Seiten und Fassungen verwenden. | V27 · Neue Version ersetzt keine freigegebene Regel. |
| K28 | Supabase | — | — | Nur freigegebene Datenansicht. Keine Produktionsmigration. | V28 · Produktionsprojekt wird abgewiesen. |
| K29 | Prometheus | Messwerte | — | Nur festgelegte Abfragen, Zeitfenster und Ziele. | V29 · Messlücke ist kein positives Ergebnis. |
| K30 | Grafana | Messwerte, Ereignisse | — | Lesen und Zuordnen. Keine Alarmunterdrückung. | V30 · Wiederholung desselben Alarms erzeugt einen Vorfall. |
| K31 | Discord | Lesen | Nachricht | Server, Kanal und Thread binden. Kein Start aus Chattext. | V31 · Falscher Thread verhindert Versand. |
| K32 | Trello | Lesen | — | Erlaubte Listen und Richtung explizit festlegen. | V32 · Eigene Rückmeldung löst keine Wiederholung aus. |
| K33 | Asana | Lesen | — | Nur ausgewähltes Projekt. Schreibfähigkeit nachweisen. | V33 · Ein Konflikt belässt beide Fassungen nachvollziehbar. |
| K34 | ClickUp | Lesen | — | Statuswerte je Liste bestätigen. | V34 · Unbekannter Status löst keinen Start aus. |
| K35 | Zendesk | Lesen | — | Vertrauliche Kundendaten minimieren. Keine autonome Außenantwort. | V35 · Personenbezogene Details fehlen im Modellauftrag. |
| K36 | Freshdesk | Lesen | — | Nur zugelassene Gruppe. Keine eigenständige Kundenzusage. | V36 · Eine fremde Supportgruppe bleibt getrennt. |
| K37 | Stripe | Ereignisse | — | Nur Testkonto und Status. Keine Zahlung oder Erstattung. | V37 · Doppeltes Ereignis löst keine Buchung aus. |
| K38 | HubSpot | Lesen | — | Nur bestätigtes Portal und Pipeline, keine Kundenänderung. | V38 · Eine andere Pipeline wird abgewiesen. |
