# Stand der 146 Arbeitspakete

Diese Liste unterscheidet laufende Entwicklung, offene Arbeit und blockierte Abnahmen. Die Spalte „Prüfpfad“ verweist auf den zugehörigen Quelltext oder das Verfahren. Ein Verweis allein bestätigt keine erfolgreiche Abnahme. Insbesondere bleiben alle 38 externen V-Nachweise ausstehend. Die Freigabegrenzen stehen im [Prüfstand](umsetzungsstand.md).

## Installation und Pilot

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| A01 Arbeitsstand und Beweisliste einfrieren | in Arbeit | Lokale Referenz bei 914ed75, Mess- und Bildprotokolle vorhanden. Endstand separat nachweisen. | [solo-baseline.mjs](../scripts/solo-baseline.mjs) |
| A02 Reproduzierbare Solo-Pakete herstellen | in Arbeit | Archiv mit Abhängigkeitsliste, Versions- und Architekturprüfung. Reproduzierbarkeit auf den übrigen Zielsystemen fehlt. | [verify.test.mjs](../deploy/solo/verify.test.mjs) |
| A03 Herausgeber und Aktualisierungen verifizieren | in Arbeit | Prüfpfad für Paket und Inventar vorhanden. Herausgeber, Schlüsselrotation und Plattformsignaturen ausstehend. | [verify.test.mjs](../deploy/solo/verify.test.mjs) |
| A04 Linux als lokale Referenz installieren | in Arbeit | Linux x64 mit Eigentümerkonto, Neustart und Kopplung geprüft. Update und Rückkehr mit demselben lokalen Programm und simulierter Vorversion getestet. Signierter Vorgänger fehlt. | [smoke.mjs](../deploy/solo/smoke.mjs) |
| A05 Windows nativ abnehmen | blockiert | Native Windows-Umgebung, Dienstrechte und Signatur fehlen. | [smoke.mjs](../deploy/solo/smoke.mjs) |
| A06 WSL getrennt von Windows abnehmen | blockiert | Fallback lokal simuliert. Getrennter WSL-Test mit echtem Systemdienst fehlt. | [smoke.mjs](../deploy/solo/smoke.mjs) |
| A07 macOS auf Intel und Apple Silicon abnehmen | blockiert | Intel- und ARM-Macs sowie Signatur und Notarisierung fehlen. | [smoke.mjs](../deploy/solo/smoke.mjs) |
| A08 Teamserver und Umzug aus Solo | blockiert | Kein freigegebenes Serverziel. Migration und Rückkehr am Ziel ausstehend. | [solo-team.test.ts](../apps/server/src/solo-team.test.ts) |
| A09 Erster vollständiger Solo-Auftrag | blockiert | Kein Echtkonto oder Kostenrahmen. Auftrag, Rückfrage und Merge nur mit Testdaten geprüft. | [solo-team.test.ts](../apps/server/src/solo-team.test.ts) |
| A10 Teamablauf unter gleichzeitiger Last | blockiert | Gemeinsames externes Ziel und reale parallele Sitzungen fehlen. | [solo-team.test.ts](../apps/server/src/solo-team.test.ts) |
| A11 Fünf Personen und sechs Alltagssituationen | blockiert | Auswertung für 30 Beobachtungen, Einwilligungen und Zeitziele lokal geprüft. Nutzerstudie mit fünf Personen ausstehend. | [pilot-evidence.test.mjs](../scripts/pilot-evidence.test.mjs) |
| A12 Ladezeit, Offline-Verhalten und Bildfehler absichern | in Arbeit | Board bis 10.000 Karten und zwei Serien mit je 100 Navigationen. Komprimierte Web-Assets. Wiederholung am unbelasteten Referenzsystem ausstehend. | [measure-overview.mjs](../scripts/measure-overview.mjs) |
| A13 Freigabematrix für den ersten Piloten | in Arbeit | Plattformentscheidungen dokumentiert. Kein signierter Freigabekandidat. | [umsetzungsstand.md](../docs/umsetzungsstand.md) |
## Sicherheit, Kosten und Betrieb

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| B01 Vertrauensgrenzen und Ausführungsprofile festlegen | in Arbeit | Projektprofile sowie Prüfungen vor Übergabe und im Lauf. Unabhängige Prüfung der Grenzen offen. | [security.test.ts](../apps/server/src/security.test.ts) |
| B02 Wegwerf-Umgebung pro Codeauftrag | in Arbeit | Isoliertes Profil sperrt ohne attestierten Worker. VM, Abbruch und Bereinigung in echter Umgebung fehlen. | [security.test.ts](../apps/server/src/security.test.ts) |
| B03 Netzwerk, Geheimnisse und Veröffentlichung trennen | in Arbeit | Zugriffe eingeschränkt und Git-Veröffentlichung an exakte Revision gebunden. Getrennte Dienste für Netz und Modelle fehlen. | [security.test.ts](../apps/server/src/security.test.ts) |
| B04 Preisgrundlage und verbindliche Obergrenzen | in Arbeit | Preisversionen, Verwaltung in den Einstellungen und Kostenvorschau eingeführt. Verbindliche Obergrenzen für echte Anbieter fehlen. | [costs.test.ts](../apps/server/src/costs.test.ts) |
| B05 Reservierungen bei Parallelität und Wiederholung | in Arbeit | Transaktionale Reservierungen und Ausgleich. Externe Last- und Wiederanlaufabnahme offen. | [costs.test.ts](../apps/server/src/costs.test.ts) |
| B06 Laufende Kosten begrenzen und abrechnen | in Arbeit | Korrekturbuchung, Mehrbelastung und Konfliktsperre im Test. Keine bestätigte Garantie für kostenpflichtige Anbieter. | [costs.test.ts](../apps/server/src/costs.test.ts) |
| B07 Unklare externe Aktionen abgleichen | in Arbeit | Bestätigungen für Jira und Git, Sperre bei unklarem Versand, Begründung für manuelle Klärung. Nicht alle Ziele haben Anbieterbelege. | [runs.test.ts](../apps/server/src/runs.test.ts) |
| B08 Berechtigungen auf allen Zugriffswegen prüfen | in Arbeit | Zugriff vor Aktion, Stream, Sitzung und Modellübergabe erneut geprüft. Technische Auslöser, Plattformwechsel und alle Rollen noch abzunehmen. | [identity.test.ts](../apps/server/src/identity.test.ts) |
| B09 Backup, Wiederanlauf und Rückkehr zur Vorversion | in Arbeit | Lokale verschlüsselte Sicherung und Wiederherstellung sowie Fehlversuch mit falschem Schlüssel geprüft. Probe mit signiertem Zielpaket offen. | [rehearsal.test.ts](../apps/server/src/backup/rehearsal.test.ts) |
| B10 Warnungen zustellen und Vorfälle behandeln | in Arbeit | Lokale Zustandswerte und Alarmregeln. Zustellung, Entzug und Entwarnung am freigegebenen Ziel ausstehend. | [observability.test.ts](../apps/server/src/observability.test.ts) |
| B11 Unabhängige Sicherheitsabnahme | blockiert | Unabhängige Sicherheitsabnahme ohne freigegebenes Ziel und Prüfstelle offen. | – |
## Planung und Projektwissen

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| C01 Versionierten Aufgabenplan speichern | in Arbeit | Lokale Graph-, Revisions-, Konkurrenz- und Fehlerfälle bestanden. Endabnahme des vollständigen Ablaufs offen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| C02 Aus Anforderungen überprüfbare Schritte ableiten | in Arbeit | Strukturierter Import aus beendetem Planungs- oder Recherchelauf. Eigenständige Erzeugung und Gesamtqualität offen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| C03 Aufwand und Preis vor der Freigabe | in Arbeit | Preisvorschau und Bindung an Revision. Prognose anhand echter Anbieterbelege offen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| C04 Plan bearbeiten, bestätigen und in Karten überführen | in Arbeit | Lokale Fälle für Doppelklick, Quellenänderung, Preiswechsel und Rechte bestanden. Frühere Quellkartentexte werden nicht archiviert. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| C05 Modellregeln um Eignung und Risiko ergänzen | in Arbeit | Regeln sowie Runner-, Kontext-, Werkzeug- und Datenklassengrenzen lokal geprüft. Unabhängige Prüfung wird markiert. Browserabnahme offen. | [model-auto.test.ts](../apps/server/src/model-auto.test.ts) |
| C06 Kosten, Qualität und Nacharbeit je Modell messen | in Arbeit | Projektbezogener Bericht einschließlich Kostenlücken, Wiederholungen und Annahme. Kontrollstichprobe aus dem Betrieb offen. | [model-report.test.ts](../apps/server/src/runs/model-report.test.ts) |
| C07 Aus Ergebnissen Modellvorschläge lernen | in Arbeit | Vergleich erst mit ausreichender Stichprobe, keine automatische Umstellung. Schattenbetrieb über eine Woche fehlt. | [model-report.test.ts](../apps/server/src/runs/model-report.test.ts) |
| C08 Projektwissen mit Quellen und Versionen | in Arbeit | Versioniertes Wissen im Projekt. Vollständige Bedien- und Konfliktprüfung ausstehend. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| C09 Verbindliche Vorgaben in jeden Auftrag übernehmen | in Arbeit | Stand des Projektwissens an Auftrag gebunden. Externe Quellen noch nicht durchgängig frisch validiert. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| C10 Rückfragen mit Optionen und Konsequenzen | in Arbeit | Optionen, Empfehlung, Konsequenz und bearbeitbare Antwort im Live-Dialog. Nutzerabnahme ausstehend. | [mcp.test.ts](../apps/server/src/mcp.test.ts) |
| C11 Planung vom leeren Projekt bis zur Übergabe | in Arbeit | Lokaler Browserfall zu Planung und Wissen. Vollständiger Weg bis zur Übergabe und Nutzertest offen. | [planning.spec.ts](../e2e/planning.spec.ts) |
## Koordination

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| D01 Abhängigkeiten und Zuständigkeit durchsetzen | in Arbeit | Abhängigkeiten, Pause, Vergabe und Abnahme mit Testausführer. Echter begrenzter Ausführer fehlt. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| D02 Planung, Frontend, Backend, Design, Test und Review zuweisen | in Arbeit | Rollen und technische Anforderungen bei der Zuweisung. Automatische Neuverteilung und reale Teamabnahme fehlen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| D03 Parallele Änderungen und Konflikte | in Arbeit | Überlappende Schreibpfade werden bei Vergabe geprüft. Branch-Konfliktlösung und integrierter Gesamttest fehlen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| D04 Übergaben mit prüfbarem Ergebnis | in Arbeit | Versionierte Übergaben, Prüfsummen, Widerruf und Eingangsbestätigung im regulären Plan. Lokale Tests inklusive Migration bestanden. Basis-Commit manuell, Prüfung am externen Repository offen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| D05 Unabhängige Tests, Review und Nacharbeit | in Arbeit | Abnahme und Review teilweise getrennt. Unabhängige Test- und Nacharbeitsschleife offen. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| D06 Mehragentenbetrieb nach Ausfall fortsetzen | in Arbeit | Lokale Wiederaufnahme und Ablauf der Reservierung geprüft. Gesamtausfall mit mehreren Agenten ausstehend. | [planning.test.ts](../apps/server/src/planning/planning.test.ts) |
| D07 Gesamtszenario vom Figma-Auftrag bis zur Abnahme | blockiert | Externe Figma- und Git-Ziele sowie Modellkosten nicht freigegeben. | – |
## Oberfläche, Prüfung und Auslieferung

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| E01 Alle Vorlagen und Zustände verbindlich zuordnen | in Arbeit | Alle 134 Referenzprüfsummen lokal bestätigt. Die hinzugekommenen Planungs- und Kostenansichten haben keine gesondert freigegebene Vorlage. | [state-registry.test.mjs](../scripts/state-registry.test.mjs) |
| E02 Pixelvergleich und Browserbedienung stabilisieren | in Arbeit | Lokaler Zwischenstand mit 102 von 134 pixelgleichen Bildern und 38 bestandenen Sonderfallprüfungen. Drei vollständige Wiederholungen und die finale Gesamtserie fehlen. | [check-repeat-stability.test.py](../scripts/check-repeat-stability.test.py) |
| E03 Playwright als isolierten Prüfauftrag anbieten | in Arbeit | Lokaler Chromium-Auftrag mit fünf bestandenen Tests und Nachweis im Review. Isolierter produktiver Worker und automatische Vergabe fehlen. | [worker.test.mjs](../deploy/browser-check/worker.test.mjs) |
| E04 Private Vorschau je Pull Request | in Arbeit | Review kann eine an die PR-Revision gebundene Aufnahme lesen. Automatischer Build, private interaktive Vorschau und Bereinigung fehlen. | [git.test.ts](../apps/server/src/git/git.test.ts) |
| E05 Vorher, Nachher und Differenz in der echten Prüfung | in Arbeit | Browserergebnis mit Profil, Prüfzeit und Bild im angemeldeten Review. Geschützte interaktive Vorschau und vollständige Vergleichsserie fehlen. | [git.test.ts](../apps/server/src/git/git.test.ts) |
| E06 Staging und Produktionsfreigabe trennen | in Arbeit | Freigaberegeln und Serialisierung für isoliertes Testziel lokal geprüft. Dauerhafter Dienst und getrennte Produktionsfreigabe fehlen. | [release.test.mjs](../deploy/preview/release.test.mjs) |
| E07 Auslieferung überwachen und zurückrollen | in Arbeit | 20 Prüfintervalle und Rückkehr nach drei Fehlern mit simulierter Uhr geprüft. Realer Docker-Versuch wegen Speicherplatz abgebrochen. Kein Routing am Ziel. | [release.test.mjs](../deploy/preview/release.test.mjs) |
| E08 Bedienbarkeit, Sprachen und Repo-Bilder aktuell halten | in Arbeit | README-Medien, Übersetzungen und ausgewählte mobile Bedienfälle. Vollständige Geräte- und Barrierefreiheitsprüfung offen. | [check-readme-media.mjs](../scripts/check-readme-media.mjs) |
| E09 Browserprüfung an einer echten privaten Vorschau | blockiert | Kein freigegebenes privates Vorschauziel. | – |
## Gemeinsame Integrationstechnik

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| F01 Gemeinsame Verträge für Konnektoren | in Arbeit | Gemeinsamer Katalog und zielgebundene Leseadapter. Vollständige Einzelrechte und getrennte Widerrufe ausstehend. | [connector-catalog.test.ts](../packages/shared/src/connector-catalog.test.ts) |
| F02 Zustellung, Wiederholung und Widerruf | in Arbeit | Versand, Sperre bei unklarem Ergebnis, n8n und Belegabgleich. Gegenproben mit allen Adaptern fehlen. | [webhooks.test.ts](../apps/server/src/automation/webhooks.test.ts) |
| F03 Bidirektionaler Ticketabgleich | in Arbeit | Manueller Import und Rückmeldung mit Konfliktprüfung vorhanden. Automatischer bidirektionaler Abgleich fehlt. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| F04 Versionierte Wissensquellen erweitern | in Arbeit | Docs-Tabs und verschachtelte Notion-Inhalte. Vollständiges Herkunfts- und Konfliktverfahren offen. | [documents.test.ts](../apps/server/src/flows/documents.test.ts) |
| F05 Prüfprotokoll für jede Verbindung | in Arbeit | Prüfskript für lokale und externe Nachweise mit Gültigkeit. Erfassung und erneute echte Nachweise fehlen. | [plan-evidence.test.mjs](../scripts/plan-evidence.test.mjs) |
| F06 Katalog, Rechte und Nachweisübersicht abgleichen | in Arbeit | Katalog für 38 Paare, Playwright und Benachrichtigungen. Dynamische Live-Belege und Zustellnachweise offen. | [connector-catalog.test.ts](../packages/shared/src/connector-catalog.test.ts) |
## Anbieterentwicklung

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| K01 GitHub App entwickeln und lokal prüfen | in Arbeit | Bestehende GitHub-App und lesender Zugriff eingeschränkt. Gesamtablauf mit Widerruf offen. | [github-app.test.ts](../apps/server/src/git/github-app.test.ts) |
| K02 GitLab entwickeln und lokal prüfen | in Arbeit | Bestehender Git-Adapter mit Prüfung der entfernten Revision. Anbieterspezifische Gesamtprüfung offen. | [hosted.test.ts](../apps/server/src/git/hosted.test.ts) |
| K03 Gitea entwickeln und lokal prüfen | in Arbeit | Bestehender Git-Adapter mit Prüfung der entfernten Revision. Anbieterspezifische Gesamtprüfung offen. | [hosted.test.ts](../apps/server/src/git/hosted.test.ts) |
| K04 Forgejo entwickeln und lokal prüfen | in Arbeit | Bestehender Git-Adapter mit Prüfung der entfernten Revision. Anbieterspezifische Gesamtprüfung offen. | [hosted.test.ts](../apps/server/src/git/hosted.test.ts) |
| K05 n8n Cloud entwickeln und lokal prüfen | in Arbeit | Zustellung und Schutz vor unklaren Wiederholungen überarbeitet. Erweiterte Fehler- und Anbieterfälle offen. | [webhooks.test.ts](../apps/server/src/automation/webhooks.test.ts) |
| K06 Allgemeine Webhooks entwickeln und lokal prüfen | in Arbeit | Zustellung und Schutz vor unklaren Wiederholungen überarbeitet. Erweiterte Fehler- und Anbieterfälle offen. | [webhooks.test.ts](../apps/server/src/automation/webhooks.test.ts) |
| K07 Linear entwickeln und lokal prüfen | in Arbeit | Ticketvorschau und Kommentarweg mit Vorgang und Quittung. Vollständiger Zwei-Wege-Abgleich offen. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K08 Jira Cloud entwickeln und lokal prüfen | in Arbeit | Ticketvorschau und Kommentarweg mit Vorgang und Quittung. Vollständiger Zwei-Wege-Abgleich offen. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K09 Sentry entwickeln und lokal prüfen | in Arbeit | Organisations- und Projektbindung, Gruppenzähler, letzte Sichtung, Release, Regression und datensparsame Karten lokal geprüft. Neustart und V09 offen. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K10 Gmail entwickeln und lokal prüfen | in Arbeit | OAuth-Rechte pro Werkzeug, Entwurf, gebundene Versandfreigabe und Klärung bei fehlender Quittung. Browser, Neustart und V10 offen. | [gmail.test.ts](../plugins/gmail/src/gmail.test.ts) |
| K11 Google Kalender entwickeln und lokal prüfen | in Arbeit | Kalenderrechte, Terminüberschneidungen, Bestätigung und Version geprüft. Zeitumstellung lokal getestet. Dauerhafte Klärung nach Neustart und V11 offen. | [calendar.test.ts](../plugins/google-calendar/src/calendar.test.ts) |
| K12 Google Drive entwickeln und lokal prüfen | in Arbeit | Drive und Docs mit Versionsbindung und Tab-Auswahl. Erweiterte Konformitätsprüfungen fehlen. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K13 Google Docs entwickeln und lokal prüfen | in Arbeit | Drive und Docs mit Versionsbindung und Tab-Auswahl. Erweiterte Konformitätsprüfungen fehlen. | [documents.test.ts](../apps/server/src/flows/documents.test.ts) |
| K14 Notion entwickeln und lokal prüfen | in Arbeit | Verschachtelte Notion-Blöcke und Tabellen. Unterseiten und weiterführende Bezüge begrenzt. | [documents.test.ts](../apps/server/src/flows/documents.test.ts) |
| K15 Slack entwickeln und lokal prüfen | in Arbeit | Thread-Versand und Sperre bei unklarem Ausgang. Positiver Empfangsnachweis ausstehend. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K16 Microsoft Teams entwickeln und lokal prüfen | in Arbeit | Thread-Versand und Sperre bei unklarem Ausgang. Positiver Empfangsnachweis ausstehend. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K17 Figma entwickeln und lokal prüfen | in Arbeit | Frame-Metadaten und Ebenen. Bildexport, Stilwerte und Versionsvergleich fehlen. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K18 Microsoft Graph entwickeln und lokal prüfen | in Arbeit | Eigene OAuth-Verbindungen mit fester Identität und Mandant, dienstweiser Zustimmung, Erneuerung und lokalem Entzug. Testmandant für V18 offen. | [graph.test.ts](../apps/server/src/connections/graph.test.ts) |
| K19 Outlook Mail entwickeln und lokal prüfen | in Arbeit | Auswahl und Import einer Nachricht, Entwurf und getrennt bestätigter Versand. Zustellung im Testpostfach und unklare Vorgänge extern zu prüfen. | [outlook.test.ts](../apps/server/src/graph/outlook.test.ts) |
| K20 Outlook Kalender entwickeln und lokal prüfen | in Arbeit | Outlook-Einzeltermine in UTC, Verfügbarkeit, Konflikte, Teilnehmer, Erstellen, Verschieben und Absage. V20 und Zeitzonenwahl offen. | [outlook.test.ts](../apps/server/src/graph/outlook.test.ts) |
| K21 OneDrive entwickeln und lokal prüfen | in Arbeit | Einzelne OneDrive-Geschäftsdatei per driveId und itemId, begrenzter Inhalt, erneute Freigabe bei Änderung. V21 und Browserprüfung offen. | [graph-files.test.ts](../apps/server/src/flows/graph-files.test.ts) |
| K22 SharePoint entwickeln und lokal prüfen | in Arbeit | SharePoint mit Sites.Selected, fester Site und Bibliothek sowie eingeschränktem Linux-DOCX-Leser. VM-Isolation und V22 offen. | [graph-files.test.ts](../apps/server/src/flows/graph-files.test.ts) |
| K23 Docker und weitere Deployment-Plattformen entwickeln und lokal prüfen | in Arbeit | Lokaler Docker-Testadapter mit zwei vorab zugelassenen Image-IDs. Vertragsfälle bestanden. Docker-Probe auf der Maschine unvollständig, separater Builddienst fehlt. | [release.test.mjs](../deploy/preview/release.test.mjs) |
| K24 Vercel entwickeln und lokal prüfen | offen | Keine vollständig gesteuerte Deployment-Integration. Die Docker-Installation allein deckt dies nicht ab. | – |
| K25 Coolify entwickeln und lokal prüfen | offen | Keine vollständig gesteuerte Deployment-Integration. Die Docker-Installation allein deckt dies nicht ab. | – |
| K26 Azure DevOps entwickeln und lokal prüfen | in Arbeit | Azure DevOps mit getrennter Auswahl für Work Items, Repository, Build und Rückmeldung. V26 und vollständige Zweigprüfung offen. | [azure.test.ts](../apps/server/src/flows/azure.test.ts) |
| K27 Confluence entwickeln und lokal prüfen | in Arbeit | Bereichsgebundene Confluence-Seiten mit Text und Tabellen. Vollständige Synchronisation fehlt. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
| K28 Supabase entwickeln und lokal prüfen | offen | Supabase-Migrationsprüfung und kontrollierte Staging-Ausführung fehlen. | – |
| K29 Prometheus entwickeln und lokal prüfen | in Arbeit | Projektmetriken, zugelassene Abfragen, Messlücken und Regeln implementiert. Auswertung durch echten Prometheus offen. | [observability.test.ts](../apps/server/src/observability.test.ts) |
| K30 Grafana entwickeln und lokal prüfen | in Arbeit | Dashboard, Ordnerprüfung und Deduplizierung von Alarm und Entwarnung lokal geprüft. Dashboard im echten Grafana offen. | [observability.test.ts](../apps/server/src/observability.test.ts) |
| K31 Discord entwickeln und lokal prüfen | in Arbeit | Kanal- und Projektbindung, getrennte Leserechte, Antwortvorschau und Beleg mit zwölf Discord-Vertragsfällen geprüft. V31 ohne Anbieterzugang offen. | [discord.test.ts](../apps/server/src/flows/discord.test.ts) |
| K32 Trello entwickeln und lokal prüfen | in Arbeit | Ausgewählte Aufgabe im gebundenen Ziel lesen und in eine Karte übernehmen. Rückweg und Konfliktfälle unvollständig. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
| K33 Asana entwickeln und lokal prüfen | in Arbeit | Ausgewählte Aufgabe im gebundenen Ziel lesen und in eine Karte übernehmen. Rückweg und Konfliktfälle unvollständig. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
| K34 ClickUp entwickeln und lokal prüfen | in Arbeit | Ausgewählte Aufgabe im gebundenen Ziel lesen und in eine Karte übernehmen. Rückweg und Konfliktfälle unvollständig. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
| K35 Zendesk entwickeln und lokal prüfen | in Arbeit | Minimierter Abruf innerhalb einer Gruppe. Weiterer Support-Workflow offen. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
| K36 Freshdesk entwickeln und lokal prüfen | in Arbeit | Minimierter Abruf innerhalb einer Gruppe. Weiterer Support-Workflow offen. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
| K37 Stripe entwickeln und lokal prüfen | in Arbeit | Testmodus, Signatur, neue Rechnungssicht, Statuswechsel und Deduplizierung lokal geprüft. Lokale Endprüfung der Bedienung und unabhängige Freigabe offen. | [flows.test.ts](../apps/server/src/flows/flows.test.ts) |
| K38 HubSpot entwickeln und lokal prüfen | in Arbeit | Dealname und Phase aus dem gewählten Portal und der Pipeline. Weitere CRM-Funktionen offen. | [selected.test.ts](../apps/server/src/flows/selected.test.ts) |
## Anbieterabnahme

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| V01 GitHub App am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V02 GitLab am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V03 Gitea am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V04 Forgejo am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V05 n8n Cloud am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V06 Allgemeine Webhooks am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V07 Linear am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V08 Jira Cloud am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V09 Sentry am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V10 Gmail am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V11 Google Kalender am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V12 Google Drive am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V13 Google Docs am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V14 Notion am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V15 Slack am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V16 Microsoft Teams am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V17 Figma am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V18 Microsoft Graph am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V19 Outlook Mail am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V20 Outlook Kalender am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V21 OneDrive am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V22 SharePoint am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V23 Docker und weitere Deployment-Plattformen am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V24 Vercel am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V25 Coolify am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V26 Azure DevOps am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V27 Confluence am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V28 Supabase am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V29 Prometheus am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V30 Grafana am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V31 Discord am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V32 Trello am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V33 Asana am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V34 ClickUp am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V35 Zendesk am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V36 Freshdesk am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V37 Stripe am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
| V38 HubSpot am Testkonto abnehmen | blockiert | Extern zurückgestellt. Es fehlen Kontofreigabe, Testziel und bereinigter Ausführungsbeleg. | [Nachweisverfahren](plan-evidence.md) |
## Unternehmensbetrieb

| Paket | Stand | Umfang und offene Abnahme | Prüfpfad |
|---|---|---|---|
| G01 Organisationen und Mandantengrenzen | offen | Bestehende Projektrollen bleiben bestehen. Organisationsgrenzen und vollständige Funktionstrennung fehlen. | – |
| G02 Aktionsgenaue Rechte und Funktionstrennung | offen | Bestehende Projektrollen bleiben bestehen. Organisationsgrenzen und vollständige Funktionstrennung fehlen. | – |
| G03 Verbindliche MFA über OIDC | in Arbeit | MFA-Kontext und frische Anmeldung unter Pflicht-OIDC. Managed IdP, Zweitadministrator und Rückweg ausstehend. | [oidc.test.ts](../apps/server/src/oidc.test.ts) |
| G04 SCIM für Benutzer und Gruppen | offen | SCIM-Provisionierung für Nutzer und Gruppen fehlt. | – |
| G05 Prüfprotokoll mit unveränderbarem Archiv | offen | Audit-Log vorhanden. Externes unveränderbares Archiv und Abgleich fehlen. | – |
| G06 Abteilungen und Kostenstellen | offen | Kosten pro Projekt vorhanden. Organisationsbezogene Kostenstellen fehlen. | – |
| G07 Aufbewahrung, Export und Löschung | offen | Vollständige organisationsbezogene Aufbewahrung, Löschung und Berichte fehlen. | – |
| G08 Datenschutz- und Compliance-Berichte | offen | Vollständige organisationsbezogene Aufbewahrung, Löschung und Berichte fehlen. | – |
| G09 Datenzugriff für zwei Datenbanken vorbereiten | in Arbeit | Inventar und asynchroner Vertrag für Projektliste und Neuanlage. SQLite-Rollback getestet. Weitere Schreibpfade, Kosten und Treiberparität offen. | [project-data.test.ts](../packages/db/src/project-data.test.ts) |
| G10 Optionales PostgreSQL und kontrollierter Umzug | offen | PostgreSQL-Treiber, Migration, Vergleich und kontrollierter Rückweg fehlen. | – |
| G11 Mehrere Server und Lastverteilung | offen | Verteilte Sperren, mehrere Server, Lastverteilung und Wiederanlauf unter Last fehlen. | – |
| G12 Hochverfügbarkeit und Wiederanlauf unter Last | offen | Verteilte Sperren, mehrere Server, Lastverteilung und Wiederanlauf unter Last fehlen. | – |
| G13 Unternehmensbetrieb getrennt freigeben | blockiert | Betriebsfreigabe setzt die Unternehmensfunktionen, Last- und Sicherheitsabnahme voraus. | – |
