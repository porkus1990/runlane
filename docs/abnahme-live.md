# Die 38 Ansichten im angemeldeten Arbeitsbereich

Die [Ausgangsmessung](reference/ausbau-states.csv) enthielt 38 Abweichungen. Die [neue Tabelle](reference/live-states.csv) verfolgt jeden dieser Fälle bis zur App und nennt die beim Funktionstest beobachteten API-Aufrufe. Die Prüfung umfasst 19 Ansichten bei 1440 × 940 und 19 bei 390 × 844 CSS-Pixeln. Sie beginnt in der regulären Web-App mit einem Besitzerkonto. Der [Übungsbereich](abnahme-praxis.md) hat eine eigene Auswertung.

## Was sich in der App prüfen lässt

| Funktion | Bedienung und Ergebnis | Ansichten |
| --- | --- | ---: |
| Suche, Navigation und Vorbereitung | Auf dem Smartphone suchen und filtern. Auf dem Desktop die Seitenleiste einklappen und die Beschreibung hinterlegen. | 4 |
| Einstellungen | Der Dialog öffnet Integrationen, Agenten und Limits oder alle Einstellungen. Mitglieder erreichen ihre Kontoeinstellungen. | 2 |
| Repository | Ein GitHub-Repository auswählen und verknüpfen. Die manuelle Eingabe bleibt im selben Dialog erreichbar. | 2 |
| Start und Rückfragen | Der Server bestätigt den Start. „Ja, beibehalten“ und „Nur E-Mail“ befüllen die Antwort. Erst das Senden schreibt sie an den wartenden Lauf. | 6 |
| Pull Requests | Der Diff zeigt den Patch. Die PR-Nummer öffnet Kommentare, den Link zu GitHub und den lokalen Bildvergleich. Abnahme und Nachbesserung verwenden den geprüften Stand. | 6 |
| GitHub, Gmail und Kalender | Der Dialog benennt die Folgen des Trennens. Das Löschen des GitHub-Zugangs erfordert eine Bestätigung. Das Deaktivieren eines Google-Dienstes erhält den gemeinsamen Zugang. | 6 |
| Linear, Sentry, n8n, Drive, Notion und Jira | Zugangsdaten im Dialog eingeben, speichern und prüfen. Bei einem Fehler bleiben Korrektur und erneute Prüfung im selben Fenster möglich. | 12 |

## Bildvergleich

Die Originale [Runlane.html](reference/Runlane.html) und [Runlane-Mockups.pdf](reference/Runlane-Mockups.pdf) bleiben unverändert. Die interaktiven Zustände stammen aus dem HTML. Die PDF zeigt eine Auswahl der Hauptansichten.

- **6 Ansichten stimmen pixelgenau überein.** Das sind die vier Navigations- und Vorbereitungszustände und beide Diff-Ansichten.
- **20 Ansichten enthalten Live-Texte und Bedienelemente für den angemeldeten Betrieb.** Beispielsweise ersetzt „Alle Einstellungen“ den Demo-Reset. Die Breite einer Bestätigungsmeldung folgt ihrem Text. Der Vergleich zählt auch diese Unterschiede.
- **12 Ansichten enthalten zusätzliche Eingabefelder.** Bei den sechs Diensten im letzten Tabellenabschnitt wächst der Dialog in der Höhe. Seine Breite bleibt bei 460 beziehungsweise 356 CSS-Pixeln. Der Test prüft Anzahl der Felder, Titel, Innenabstände, Schaltflächen und Ausrichtung.

Der Bildtest zählt jeden abweichenden Pixel. Es gibt keine Masken oder Toleranzschwellen. Die zusätzliche Layoutprüfung misst Geometrie und Stile der gemeinsamen Elemente am Original und in der App. Die [Messwerte](reference/live-states.csv) führen die vollständigen Außenmaße auf. Leere Maßangaben kennzeichnen einen vollständigen Bildvergleich ohne separaten Dialogtest.

## Gesamtergebnis

Die Prüfung des App-Stands `6f31512` enthält auch alle 22 Folgeansichten nach Abnahme, Nachbesserung und Änderungen an den neun Diensten. Alle 22 entsprachen dem Original pixelgenau. Es gab keinen offenen Bedienpfad. Für die automatisierten Prüfungen bestanden 30 Playwright-Tests, 74 Tests für Verbindungen, Plugins und Übersetzungen sowie die Typprüfung für Server, Web-App und Browser-Tests.

Im [Protokoll der 134 Bildpaare](reference/live-checksums.csv) stimmen 101 Paare vollständig überein. 32 enthalten die oben beschriebenen Live-Anpassungen. Bei der Desktop-Ansicht `fix-1440` wichen sechs Pixel an zwei Symbolen ab. Die Wiederholung lieferte dort ein identisches Bild und bei `review-1440` vier abweichende Pixel. Die sechs pixelgleichen Fälle aus der Gruppe der 38 stimmten auch in dieser Kontrollmessung überein.

Die getrennte Hauptansichtenprüfung mit Chromium 156.0.8078.79 und einer Pixeldichte von 1,5 fand zunächst 81 abweichende Pixel an den Symbolen der Desktop-Integrationen. Beim erneuten Vergleich mit demselben Build stimmten alle 14 HTML-Hauptansichten und alle zehn in der PDF enthaltenen Bilder pixelgenau überein. Beide Durchgänge ergaben an den gemessenen Elementen einen maximalen Positionsversatz von null CSS-Pixeln. Die geringfügigen Schwankungen der Rasterung sind im Zustandsprotokoll nicht herausgerechnet.

## Was die Tests belegen

Die Bildprüfung nutzt den Produktionsbuild mit lokalen Antworten der API. Der Browser bedient die regulären Seiten. Das Testprogramm prüft bei jedem Schreibvorgang die erwartete Anfrage und das sichtbare Ergebnis. Für die Ergebnisvorschau stammen die Beispiel-PNGs aus der Höhenprofilansicht der Vorlage. Die separate Browserprüfung verwendet unabhängige PNGs und testet auch defekte Bilddaten.

Die Playwright-Tests nutzen den lokalen Runlane-Server mit eigener Datenbank. Sie prüfen unter anderem das Verknüpfen eines lokalen Repositorys, das Verwalten von Zugängen, Plugin-Berechtigungen, die Google-Autorisierungsanfrage, den Austausch eines Schlüssels und die Rückmeldung an einen Lauf. Externe Anbieterantworten und GitHub-Prüfdaten sind Testdaten. Die Tests veröffentlichen keine Kommentare bei GitHub, führen keinen echten Modellauftrag aus und autorisieren kein privates Google-Konto. Die Serverprüfungen decken auch den Austausch von OAuth-Tokens und die Anfragen der sechs Anbieter ab.

## Reproduzieren

Nach der Installation der Abhängigkeiten und von Chromium werden für den Pixelvergleich Python 3 und Pillow benötigt. Für einen eigenen Browserpfad kann `CHROMIUM_PATH` gesetzt werden.

```sh
pnpm --filter @werkbank/web build
node scripts/reference-states.mjs test-results/visual/reference
VISUAL_VERIFY_GOOGLE_SCOPE=1 node scripts/compare-states.mjs docs/reference/Runlane.html test-results/visual --layout
```

Der strenge Pixeltest meldet bei jeder Abweichung Exitcode 1. Die beiden folgenden Auswertungen lassen sich unabhängig davon aufrufen. Die Layoutprüfung lehnt offene Fälle, Browserfehler, fehlende Schreibvorgänge und Messungen aus dem Übungsbereich ab. Sie prüft zusätzlich die 18 Ergebnisse der Dienstaktionen und die vier bestätigten Prüfentscheidungen.

```sh
node scripts/check-live-states.mjs test-results/visual
node scripts/report-states.mjs test-results/visual/reference test-results/visual/vergleich.html test-results/visual
```

Für Teilprüfungen können beide Skripte mehrere Messordner auswerten. Bei wiederholten Fällen gilt jeweils die letzte vollständige Messung. Die CSV-Spalte mit den Schreibzugriffen enthält auch die vorbereitenden Schritte des Tests.
