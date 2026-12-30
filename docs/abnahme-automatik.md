# Abnahme der Auftragsautomatik

Der Plan basiert auf `961a829`. Die zweite Prüfrunde ab `211d958` ergänzt die 18 zuvor teilweise umgesetzten Pakete und berücksichtigt die Änderungen auf `main` bis `6df88fe`. Alle Tests verwenden synthetische Daten auf einem Linux-Testrechner. Es wurde kein privates Projekt umgestellt. Die beiden Live-Abnahmen RA47 und RA48 einschließlich der Nachweise zu echten Verbindungen bleiben offen.

## Lokale Ergebnisse

- Im regulären Arbeitsbereich öffnen Besitzer die **Auftragsautomatik** direkt im Projektboard. [Browserprotokoll und Regelvergleich](automation-pilot.md) dokumentieren Auslöser, Bedienhandlungen, Sperren, externe Kosten und verwendete Testdienste.
- Die auf `main` hinzugekommene Übernahme aus **Bereit** ändert das Verhalten gegenüber dem ursprünglichen Plan. Die Vorschau und der ausgeschaltete Modus starten nichts. Bei aktiver Übernahme werden auch bereits vorhandene, zulässige Code-Karten in **Bereit** bearbeitet. Wer jedes Ticket einzeln beauftragen möchte, schaltet die Übernahme aus. Ein leeres Budget hat keine Auftragsgrenze. Ein Budget von 0 sperrt bezahlte Läufe.
- Bei Unterbrechungen vor und nach dem Speichern, mehrfacher Zustellung, verlorenen Bestätigungen, Entzug von Rechten und ungeklärten Außenwirkungen prüfen die [Fehlerreihen](../apps/server/src/automation/resilience.test.ts) und [Adaptertests](automation-quality.md) jeweils den tatsächlichen Zustand der lokalen Ziele. Der Neustarttest startet einen eigenen Server ohne Browser, verweigert einen zweiten Schreiber und prüft nach einem erzwungenen Abbruch die erhaltene Laufkennung.
- Die [Wiederherstellungsprobe](../apps/server/src/backup/rehearsal.test.ts) läuft in einem getrennten Verzeichnis. Nach einer Rücksicherung bleibt der Start bis zum [Abgleich](betrieb.md#abgleich-nach-dem-zurückspielen) gesperrt. Der Test mit einer nach dem Sicherungszeitpunkt bestätigten Zustellung weist eine fälschliche Freigabe zur Wiederholung ab.
- Echt ausgeführt wurden SQLite, Browser, Loopback-HTTP, lokale Git-Repositories, Unix-Sockets, Serverneustart und Dateisystemübergabe. Simuliert wurden externe Laufanbieter und Kosten, Sentry-Antworten, Git-Provider, CI, Auslieferungsziele und Messwerte. Für den geschützten Merge wird ein Host mit atomarer Versionsprüfung benötigt. Weitere Einzelheiten stehen in den [Anforderungen an Git und Auslieferung](automation-quality.md).

### Laufzeit und Abdeckung

Der [Lasttest](../apps/server/src/automation/resilience.test.ts) verwendet zehn Projekte mit je 100 Karten und zehn gleichzeitig fälligen Eingängen. Pro Modus werden 24 Gruppen gemessen. Die Reihenfolge wechselt jeweils, nach jeder Gruppe wird der gleiche Ausgangsstand wiederhergestellt. Gemessen wird vom Eingang der Aufträge bis zu zehn eindeutigen Laufvergaben einschließlich des Spaltenauslösers. Der Grenzwert für das 95. Perzentil beträgt zwei Sekunden bei verfügbarer Kapazität. Die Messung umfasst keine Anbieterzeit.

Messung vom 30.12.2026 auf dem Stand `16c11bf` mit Linux x64 und vier verfügbaren CPU-Kernen (Intel Xeon Platinum 8370C). Die Werte sind auf Millisekunden gerundet. Bei 24 Gruppen liegen die beiden langsamsten Messungen am 95. Perzentil und am Maximum.

| Auftragsautomatik | Median | 95. Perzentil | Maximum |
| --- | ---: | ---: | ---: |
| Aus | 237 ms | 352 ms | 687 ms |
| An | 395 ms | 753 ms | 770 ms |

Beim ersten Gesamtlauf mit drei parallelen Testprozessen und gemeinsamem Prozesszustand lag das 95. Perzentil mit Automatik bei 2.236 ms und damit über dem Ziel. Im separaten Nachlauf waren es 483 ms, in der abschließenden Einzelmessung mit den festgeschriebenen Paketversionen 753 ms. Das Ziel ist für den isolierten Test erfüllt. Eine Zusage für gleichzeitig ausgelastete Rechner lässt sich daraus nicht ableiten.

### Testumfang

Der erste Gesamtlauf vor dem Zusammenführen umfasste 2.949 Tests in 274 Dateien. 2.904 bestanden, 30 schlugen fehl und 15 wurden übersprungen. Die 17 betroffenen Dateien liefen anschließend isoliert. Nach Aktualisierung der OpenAPI-Beschreibung bestanden auch die Prüfungen der letzten betroffenen Datei. Der übernommene Budgettest prüft jetzt zusätzlich die Ablehnung eines nicht angemeldeten Runners.

Auf dem zusammengeführten Stand mit den im Lockfile festgelegten Paketversionen bestanden Build, Paketgrößenprüfung (164,1 von 173,8 kB gzip), Typprüfung, Lint, Formatprüfung, 53 gezielte Tests, zwei separate Fehler- und Lasttests sowie 16 Browserfälle in Chromium. Die Browsertests verwendeten für den Testserver einen freien Mindestspeicher von 1 %. Die Prüfung des regulären Speicherstopps lief getrennt. Es gab nach der Zusammenführung keinen zweiten vollständigen Durchlauf über alle Testdateien.

Die [Einzelnachweise der 18 Arbeitspakete](automation-evidence.json) enthalten den geprüften Code-Stand, Voraussetzungen, Dateien, Ergebnisse, externe Kosten und Rückwege.

## Abgleich mit den 48 Paketen

„Lokal“ bezeichnet implementiertes, lokal geprüftes Verhalten. Die Zuordnung ersetzt keine Live-Abnahme.

| Paket | Stand | Ergebnis oder offene Grenze |
| --- | --- | --- |
| RA01 | Lokal | Die [Startwege](auftragsautomatik.md) und die bestehenden Import-, Termin-, Trigger- und Sammeltests erfassen getrennte Auslöser. |
| RA02 | Lokal | Import- und Starthinweise sind auf Deutsch und Englisch angepasst. |
| RA03 | Lokal | Versionierte Projektregel, Prüfung der Besitzersitzung und Konflikt bei veraltetem Stand. |
| RA04 | Lokal | Ohne Übernahme bleiben Bestandskarten unberührt. Die auf main ergänzte Übernahme von Code-Karten in „Bereit“ wird vor dem Speichern ausgewiesen. Der Pilot enthält 1.000 Karten. |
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
| RA19 | Lokal | Bei gesetztem Limit gelten gemeinsame Reservierungen und eine Sperre bei unklarer Abrechnung. Der 70-plus-70-Fall bei einem Budget von 100 ist abgedeckt. Strikte Ausführung erfordert eine durchsetzbare Grenze. |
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
| RA38 | Lokal | Zwei simulierte Runner pro CLI. Nur ein angemeldetes Ersatzgerät mit Kapazität, dessen Token für alle oder dieses Projekt gilt, darf übernehmen. Veraltete Rückmeldungen werden abgelehnt. |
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
