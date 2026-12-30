# Abnahme der Auftragsautomatik

Der Plan basiert auf `961a829`. Die zweite Prüfrunde ab `211d958` ergänzt die 18 zuvor teilweise umgesetzten Pakete. Die Ausführung erfolgt im regulären Arbeitsbereich mit der Migration 0014. Die erste Aktivierung ist eine Entscheidung pro Projekt. Kein vorhandenes Projekt wurde umgestellt, keine kostenpflichtige Ausführung oder externe Zustellung wurde getestet. Die Live-Nachweise V01–V38 sind offen.

## Lokale Ergebnisse

- Im Produktionsbuild unter Chromium durchlief ein Ticket den Weg vom Auftrag über eine Abhängigkeit bis zum bestätigten Ergebnis. Der Browser zählte **null manuelle Kartenbewegungen** und genau einen Lauf für die Folgeaufgabe. Weitere Fälle decken Beobachtung, Pause, Fortsetzung, Rückfrage, Einmaltermin, Widerruf, Direktlink, Tastatur, Touch und deutsche sowie englische Texte ab. [Desktop](media/workspace/de/order-1440.png) und [Mobil](media/workspace/de/order-390.png) zeigen den Testausführer `fake`.
- Zehn Projekte mit je 100 bestehenden Karten, zwei Neustarts aus einer Datenbankkopie und 100 Wiederholungen eines Auftrags erzeugten nur den erlaubten Lauf. Das 95. Perzentil der lokalen Regelaktivierung und wiederholten Einzelprüfung lag beim Abschlusslauf bei **34,1 ms** und das Maximum bei **96,0 ms**. Die Leerlaufprüfung bei gleichem Bestand lag im 95. Perzentil bei 2,19 ms mit ausgeschalteter und 2,38 ms mit eingeschalteter Regel. Der Test misst die Serverlogik auf dem lokalen Linux-Testsystem mit vier CPU-Kernen. Er misst weder Reaktionszeit eines echten Anbieters noch 1.000 gleichzeitig aktive Aufträge.
- Nach Entzerrung der Testläufe bestanden die vorhandenen Grenztests für 5.000 wartende Läufe und für den Import von 10.000 Einträgen. Der Importlauf brauchte rund 94 Sekunden einschließlich Teststart. Der erste parallele Versuch überschritt das Zeitlimit. Die Grenzwerte der beiden Leistungstests blieben unverändert.
- Die Integrationsrunde mit 107 Tests und die Sicherungsrunde mit 52 Tests überschnitten sich. Beide bestanden. Auch die Rollenmatrix für eigene und fremde Projekte, TypeScript für Server und Web, ESLint für geänderte TypeScript-Dateien und der Web-Build bestanden. Die Prüfung umfasst die betroffenen Bereiche. Eine vollständige Ausführung aller Tests dieses Monorepos auf allen Zielsystemen steht aus.
- Simuliert wurden Ausführer und Kosten, Sentry-Antworten, Git-Provider, CI, Auslieferungsdienst und Messwerte. SQLite, die lokale HTTP-Schicht, der Serverneustart, Browser, lokale Git-Repositories und Dateisystemübergabe liefen tatsächlich.

## Abgleich mit den 48 Paketen

„Lokal“ bezeichnet implementiertes, lokal geprüftes Verhalten. Die Zuordnung ersetzt keine Live-Abnahme.

| Paket | Stand | Ergebnis oder offene Grenze |
| --- | --- | --- |
| RA01 | Lokal | Die [Startwege](auftragsautomatik.md) und die bestehenden Import-, Termin-, Trigger- und Sammeltests erfassen getrennte Auslöser. |
| RA02 | Lokal | Import- und Starthinweise sind auf Deutsch und Englisch angepasst. |
| RA03 | Lokal | Versionierte Projektregel, Prüfung der Besitzersitzung und Konflikt bei veraltetem Stand. |
| RA04 | Lokal | Aktivierung übernimmt keine Bestandskarte. Der Pilot enthält 1.000 Karten. |
| RA05 | Lokal | Dauerhafte Aufträge, eindeutige Vorgänge und Abgleich des Inhalts bei Wiederholung. |
| RA06 | Lokal | Gemeinsame Entscheidung für Vorschau und Ausführung. Die Vorschau erzeugt keinen Lauf. |
| RA07 | Lokal | Fällige Aufträge überstehen einen Neustart. Nicht bestätigte externe Wirkungen bleiben im Abgleich. |
| RA08 | Lokal | Termin, manueller Start und API verwenden denselben Auftrag. Eine Serie braucht eine eigene Freigabe und hat pro Termin einen eindeutigen Beleg. |
| RA09 | Lokal | Eine fehlende Beschreibung kann der Besitzer nachreichen. Ein unklarer Repository-Bezug stoppt. |
| RA10 | Lokal | Abhängigkeiten, Archivierung, freie Runner und Budget werden bei der Vergabe geprüft. |
| RA11 | Lokal | Beide Boards und Ticketdetail beziehen den Auftragsstand vom Server. Die Bewegung folgt den Spaltenrollen. |
| RA12 | Lokal | Der Browserlauf erreicht den Abschluss ohne Verschieben. Entwürfe bleiben ungestartet. |
| RA13 | Lokal | Herkunft und Berechtigung sind getrennt. Externer Text erteilt keine Freigabe. |
| RA14 | Lokal | Cockpit und Issues behalten ihre Quellkennung. Eindeutige Verweise verknüpfen die Belege im Projekt und verhindern eine zweite Beauftragung. Konflikte bleiben sichtbar. |
| RA15 | Lokal | Sentry-Überwachung mit Gruppen- und Versionsbindung. Der Besitzer bestätigt die Auslieferung. |
| RA16 | Lokal | [38 Anbindungen](automation-sources.md) mit getrennten Rechten. Jira und Linear unterstützen beleggebundene Rückmeldungen. Unklare Zustellungen bleiben gesperrt. |
| RA17 | Lokal | Verbindliche Vorgaben und Kriterien gehen vor. Ein optionaler, budgetierter Modellvorschlag erhält kein Ausführungsrecht. Widersprüche ergeben eine Rückfrage. |
| RA18 | Lokal | Kartenwahl hat Vorrang. Nur bei ausdrücklicher Freigabe für beide CLI-Anbieter werden für neue Code-Aufträge verfügbare, befugte Ausführer nach Modellpreis und Last ausgewählt. |
| RA19 | Lokal | Gemeinsame Reservierungen und Sperre bei unklarer Abrechnung. Der 70-plus-70-Fall bei einem Budget von 100 ist abgedeckt. Strikte Ausführung erfordert eine durchsetzbare Grenze. |
| RA20 | Lokal | Bestätigte Sachregeln, Auswahl mit Begründung und persönlicher Zuständigkeit. Eine veraltete Antwort erteilt keine weitere Freigabe. |
| RA21 | Lokal | Pflichtteile, unabhängige Ideen, Tiefe, Herkunft und Budget werden getrennt geprüft. |
| RA22 | Lokal | Separate Vergabe der bestätigten Revision. Überschneidende Schreibpfade warten. |
| RA23 | Lokal | CI und Revisionen sichern Entwicklerübergaben. Für Planung und Test wird ein vorab festgelegter Inhalt geprüft. Widerruf entwertet den Nachweis. |
| RA24 | Lokal | Pflichtteile, Codeintegration und Übergaben begrenzen den Abschluss. |
| RA25 | Lokal | CI- und Browsernachweise sind an Kriterien und Revision gebunden. |
| RA26 | Lokal | Begrenzte Nacharbeit für Tests und CI. Wiederholte Meldungen desselben Fehlers ergeben keine unbegrenzte Schleife. |
| RA27 | Lokal | Die Codeprüfung benötigt Zugriff auf den konkreten Stand. Ein reiner Bericht genügt nicht. |
| RA28 | Lokal | Unklare Zustellungen blockieren erneute Vergabe und unbestätigte Wiederholung. |
| RA29 | Lokal | Ziel, Stand, geschützte Pfade, Prüfungen und persönliche Freigaben werden ausgewertet. |
| RA30 | Lokal | Geschützte Integration mit einmaligem Ticket und Abgleich nach Antwortverlust. Die einfache GitHub-REST-Anbindung erfordert weiterhin einen manuellen Merge. |
| RA31 | Lokal | Ein getrennter Prozess prüft Staging, Freigabe, unverändertes Artefakt und Messwerte. Die Testziele laufen lokal. |
| RA32 | Lokal | Regressionen stoppen weitere Auslieferungen. Nur eine ausdrücklich erlaubte Rückkehr ohne Datenmigration wird automatisch ausgeführt und nachgeprüft. |
| RA33 | Lokal | Eine gemeinsame Runner-Ursache wird für sichtbare Tickets zusammengefasst. |
| RA34 | Lokal | Steuerung des Auftrags und seiner Teile im bestehenden Ticketdialog. |
| RA35 | Lokal | Projektregel mit Vorschau, Bestätigung und Versionskonflikt. |
| RA36 | Lokal | Persönliche Benachrichtigungen, erneute Rechteprüfung, dringende Risiken, UTC-Ruhezeiten und optionale Tagesübersicht. |
| RA37 | Lokal | Der zweite Server wurde abgewiesen. Bei zu wenig Speicher meldete die Bereitschaftsprüfung 503. Nach hartem Prozessabbruch blieb dieselbe Laufkennung ohne Browser erhalten. |
| RA38 | Lokal | Zwei simulierte Runner pro CLI. Nur ein angemeldetes und projektgebundenes Ersatzgerät mit Kapazität darf übernehmen. Veraltete Rückmeldungen werden abgelehnt. |
| RA39 | Lokal | Auftrag, Projekt und Instanz können neue Arbeit sperren. Beendigung aktiver Arbeit ist getrennt steuerbar. |
| RA40 | Lokal | Kosten, Wartegründe, überfällige Aufträge, manuelle Bewegungen, persönliche Entscheidungen, unbeaufsichtigte Abschlüsse und Alarme. |
| RA41 | Lokal | Je 100 Wiederholungen für Transaktionsabbruch, erneutes Öffnen, Sperren, Rechte, Budget, unbekannte Zustellungen, CI, Integrations- und Auslieferungsfehler. Keine doppelte Wirkung in diesen Fällen. |
| RA42 | Lokal | [Browserprotokoll](automation-pilot.md) für Auftrag, Eingang, Serie, Aufteilung und Rückfrage. Deutsch, Englisch, Tastatur, Touch, Direktlink und Overlay. |
| RA43 | Lokal | Zehn Projekte mit je 100 Karten und zehn gleichzeitig fälligen Eingängen. Vergleich mit und ohne Auftragsautomatik, Prüfung auf getrennte Projekte und einmalige Reservierung. |
| RA44 | Lokal | Eine zurückgespielte Datenbank bleibt vor dem Laden der Dienste gesperrt. Der Abgleich verlangt Einzelbelege, passende Schlüssel und eine Prüfung des Zeitraums seit der Sicherung. |
| RA45 | Lokal | 48 synthetische Verläufe und drei gespeicherte Regelversionen. Keine verbotene Aktion, keine Vergabe im Beobachtungsmodus. [Ergebnisse](automation-pilot.md) |
| RA46 | Lokal | [Pilot](automation-pilot.md) mit privater Datenbank, Testausführer, geschütztem Testanbieter, Staging, Produktionssimulation und Rücknahme. Keine Live-Zugänge oder externen Kosten. |
| RA47 | Offen | Echte Pilotabnahme gemäß Vorgabe zurückgestellt. |
| RA48 | Offen | Keine produktive Ausweitung auf Projekte, Ziele oder Verbindungen. |

Die zugehörigen Tests liegen in [Serverautomatik](../apps/server/src/automation), [Planung](../apps/server/src/planning/planning.test.ts), [Wiederherstellung](../apps/server/src/backup/backup.test.ts) und [Browser](../e2e/automation-tasks.spec.ts). Für den Betrieb gelten die [Einrichtung](auftragsautomatik.md) und die [Anforderungen an Git und Auslieferung](automation-quality.md).
