# Abnahmevorlagen

`Runlane.html` und `Runlane-Mockups.pdf` sind die unveränderten Originale. Das HTML enthält Inter, die Symbole und alle Beispieldaten. Die PDF enthält zehn PNGs für die ersten fünf Ansichten. Posteingang und Agenten sind nur im HTML enthalten. Eine Abweichung zwischen den Vorlagen ist ein Befund und darf nicht durch Überschreiben des Originals verschwinden.

## Angemeldeter Arbeitsbereich

Die [aktuelle Live-Auswertung](../abnahme-live.md) und die [38 Messreihen](live-states.csv) vergleichen die zuvor abweichenden Zustände mit den Originalen. Die Option `--layout` ergänzt den Vollbildvergleich um eine unabhängige Messung der Dialoge und Statusmeldungen.

## Interaktiver Übungsbereich

Der [Bericht zur Übung](../abnahme-praxis.md) und die [Tabelle mit allen Zuständen](praxis-states.csv) trennen den Übungsbereich vom angemeldeten Betrieb. In der installierten App führt `/practice/` in die lokale Übung. Für diese Prüfung kommen die Beispieldaten aus der Anwendung selbst. Der Test bricht bei einem externen Aufruf oder einer Anfrage an `/api/` ab. Das HTML dient als unabhängige Vorlage.

```sh
pnpm --filter @werkbank/web build
node scripts/reference-states.mjs test-results/practice/reference
node scripts/compare-states.mjs docs/reference/Runlane.html test-results/practice --practice
node scripts/report-states.mjs test-results/practice/reference test-results/practice/galerie.html test-results/practice
```

Der letzte Befehl erzeugt eine offline nutzbare HTML-Datei mit den eingebetteten Bildpaaren. Nachprüfungen in weiteren Verzeichnissen können als zusätzliche Argumente folgen. Zwei verschiedene Betriebsarten dürfen dabei nicht vermischt werden.

## Hauptansichten und Bedienung mit API-Testdaten

Zuerst die Abhängigkeiten installieren und die Web-App bauen. Die Vergleiche laufen ohne Anmeldedaten und ohne externen Netzwerkzugriff. Für ein lokal installiertes Chromium kann `CHROMIUM_PATH` gesetzt werden.

```sh
pnpm --filter @werkbank/web build
node scripts/compare-workspace.mjs
python3 scripts/compare-reference-pdf.py
node scripts/reference-states.mjs test-results/visual/reference
node scripts/compare-states.mjs docs/reference/Runlane.html test-results/visual
```

Der PDF-Vergleich benötigt Python 3, PyMuPDF und Pillow. Als Eingabe dienen die im ersten Schritt entstandenen Bilder. Der PDF-Test öffnet die eingebetteten PNGs aus dem Original und prüft deren Abmessungen sowie jeden RGB-Wert gegen die Web-App und das HTML. Seitenbeschriftungen und Ränder der Präsentation gehören nicht zur App. Der Zustandsvergleich verwendet Python 3 und Pillow für die pixelgenaue Prüfung der PNGs.

Der HTML-Vergleich schreibt unter `test-results/comparison` je Fall die Bilder `expected`, `real` und `diff`, die Geometrie, `measurements.json` und `environment.json`. Der PDF-Vergleich ergänzt `pdf.json`. Ein einzelner Farbunterschied führt zum Fehler. Ein Diagnosebericht ohne Freigabe lässt sich mit `node scripts/compare-workspace.mjs docs/reference/Runlane.html test-results/comparison --report-only` erzeugen.

Der Test fixiert Browserzeit, Sprache, Zeitzone und Pixeldichte. Chromium zeichnet vollständige Frames. Jede Seite muss für sich zwei identische aufeinanderfolgende Aufnahmen liefern. Die Höhe der Hauptansichten richtet sich nach dem Mockup-Inhalt. Die App wird aus dem Web-Build geladen. Der Test beantwortet API-Anfragen mit den Beispieldaten aus dem HTML. Bei der PR-Vorschau liefert der Test die Beispielgrafik als PNG und ihre CSS-Abmessungen. Die restliche Seite rendert die App selbst. Den Wechsel zwischen zwei unabhängigen Bildern, fehlerhafte Bilddaten und fehlende Checks prüft `e2e/workspace.spec.ts` gesondert.

## Welche Bilder es gibt

| Bereich | Format und Umfang | Prüfstatus |
|---|---|---|
| Übersicht, Start vorbereiten, PR-Prüfung, Board, Integrationen | Je 1.440 und 390 CSS-Pixel | Vergleich mit HTML und PDF |
| Posteingang, Agenten | Je 1.440 und 390 CSS-Pixel | Vergleich mit HTML |
| Navigation, Suche, Aufgabenanlage, Projekte und Aufgaben | Feste Fenster von 1.440 × 940 und 390 × 844 | HTML-Referenzen |
| Startschritte, Pause, Rückfrage, Antwort und Ergebnisentscheidung | Dieselben Fenster, einschließlich Bestätigungen | HTML-Referenzen |
| Filter und neun Integrationsdialoge vor und nach Umschalten | Dieselben Fenster | HTML-Referenzen |

`scripts/reference-states.mjs` führt die Aktionen im interaktiven Entwurf aus. Unter `test-results/visual/reference` enthält `states.json` die exakten Aktionsfolgen, Dialogtitel, Fenstergrößen und Dateien. 68 Fälle ergeben 134 Bilder. Die eingeklappte Seitenleiste gilt nur für Desktop und das mobile Menü nur für Mobilgeräte. Die 134 Bilder schließen die Grundansichten in fester Fensterhöhe ein. Der [Abnahmebericht](../abnahme-solo-team.md) enthält das Vergleichsergebnis und den Freigabestand.

Die Vorlage simuliert das Verbinden eines Kontos ohne Zugangsdaten. Die App prüft die Berechtigungen beim Anbieter. Abweichungen zwischen Vorlage und App werden im Abnahmebericht einzeln erfasst.

Der Zustandsvergleich `compare-states.mjs` verwendet den Katalog unter `test-results/visual/reference`. Er öffnet die gebaute App mit wiederholbaren API-Beispieldaten für den jeweiligen Ausgangszustand. Die Interaktionen laufen über die Bedienelemente. Der Test prüft bei Änderungen den API-Aufruf und anschließend den sichtbaren Zustand. Für erfolgreich erreichte Zustände schreibt er jeweils `expected`, `real` und `diff` sowie die Anzahl abweichender Pixel. `states-measurements.json` listet nicht zugeordnete oder fehlgeschlagene Aktionen gesondert als `uncompared`. Die `attempt`-Bilder zeigen den erreichten Zwischenstand und zählen nicht als Vergleich. Der Prozess endet bei offenen Zuständen, Browserfehlern oder einem einzigen abweichenden Pixel mit Fehlerstatus.

`VISUAL_DIST` kann auf ein separates Web-Build zeigen. `VISUAL_REFERENCE` erlaubt die Wiederverwendung desselben Referenzkatalogs in einem anderen Ausgabeverzeichnis. `VISUAL_CASE` wählt Fälle per regulärem Ausdruck nach Name oder `name@fensterbreite` aus. Beide Skripte verwenden dieselben Chromium-Flags, dieselbe feste Zeit und dieselbe Pixeldichte. Mit `VISUAL_VERIFY_GOOGLE_SCOPE=1` prüft der Zustandsvergleich zusätzlich, dass eine alleinige Drive-Freigabe Gmail und Kalender nicht als verbunden anzeigt.

| Zustand | Verhalten der App für den Vergleich |
|---|---|
| Beschreibung, Repository, Runner | Beschreibung ergänzen, ein zugängliches GitHub-Repository auswählen oder manuell verknüpfen und einen berechtigten Runner zuweisen. |
| Aktive Aufgabe FAH-23 | Die Vorlage zeigt bei FAH-23 ein Repository und bei FAH-24 im gleichen Projekt eine fehlende Verknüpfung. Die App verwendet eine gemeinsame Repository-Liste für das Projekt. |
| Start, Pause und Rückfrage | Die API nimmt einen Start in die Warteschlange auf. Die Pause gilt für den Arbeitsbereich. Eine gespeicherte Antwort setzt die Arbeit über einen Folgelauf fort. |
| Abnahme und Nachbesserung | Die App bestätigt die gespeicherte Entscheidung in der Prüfansicht. Sie prüft bei der Abnahme Revision und Checks und lässt den Pull Request offen. |
| Integrationen | Verbundene Konten werden über ihre Kontoverwaltung getrennt. Gmail und Kalender teilen die Google-Verbindung und lassen sich unabhängig deaktivieren. Neue Konten erfordern Eingaben und eine Zugangsprüfung. Im Vergleich liefert eine lokale API die Prüfergebnisse zu Testdaten. |
| Einstellungen | Der Link öffnet die Einstellungen der App. Die Vorlage öffnet einen Dialog für die Bedienung des Prototyps. |

Die Abweichungen zwischen diesen Abläufen und dem Entwurf bleiben im Bericht sichtbar.

## Bildpaare offline ansehen

Nach dem Zustandsvergleich erzeugt der folgende Befehl eine einzelne HTML-Datei mit den unveränderten Aufnahmen. Das funktioniert auch bei einem fehlgeschlagenen Pixelvergleich. Nicht erreichte Zustände erscheinen separat. Die Datei enthält die Bilder selbst und benötigt beim Betrachten keine Verbindung zum Server.

```sh
node scripts/report-states.mjs test-results/visual/reference test-results/vergleich.html test-results/visual
```

Weitere Ordner mit gezielten Nachläufen können in zeitlicher Reihenfolge angehängt werden. Für denselben Zustand und dieselbe Fensterbreite gilt immer das letzte Ergebnis, auch bei einer Abweichung. Für einen überprüfbaren Bericht die einzelnen Messprotokolle aufbewahren.

Die [Einzelliste für Solo und Team](solo-team-states.csv) nennt zu jeder Vorlage die Fensterbreite, die Zahl der abweichenden Pixel und den nächsten Prüfpunkt. Die Pfade in den letzten drei Spalten beziehen sich auf das separat bereitgestellte ZIP mit den Bildpaaren.

## Ausbau mit Alpha 3

Die [aktuelle Einzelliste](ausbau-states.csv) enthält alle 134 Aufnahmen. Je Fensterbreite stimmen 48 Aufnahmen überein und 19 weichen ab. Die Dateinamen beziehen sich auf das Archiv `Runlane-Ausbau-Bildpaare.zip`. Die frühere Liste für Alpha 2 bleibt als Ausgangsstand erhalten.

Im ersten Durchlauf gab es 89 Übereinstimmungen, 38 Abweichungen und sieben fehlende Bildpaare. Der Nachlauf umfasste die sieben fehlenden Paare und sechs Kontrollaufnahmen. Die Vorlage blieb unverändert. Drei der wiederholten Desktopaufnahmen waren im ersten Durchlauf an vier Pixeln der eingebetteten Beispielvorschau unterschiedlich. Bei erneutem Rendern entsprachen sie der Vorlage. Die übrigen drei Kontrollaufnahmen reproduzierten ihre Abweichungen. Die Prüfung verwendet keine Toleranz.

Nach der Aufteilung des Web-Bundles wurden die Hauptansichten zweimal vollständig geprüft. Alle 14 HTML-Vergleiche und alle zehn PDF-Vergleiche waren in beiden Durchläufen pixelgleich. Der zusätzliche Stichprobentest von Rückfrage und Review in den **festen Zustandsfenstern** zeigte bei der Desktop-Prüfansicht erneut vier abweichende Pixel in der eingebetteten Beispielvorschau. Die übrigen drei Aufnahmen waren pixelgleich. Die Einzelliste beschreibt den zusammengehörigen Durchlauf vor der Aufteilung. Das separate Stichprobenergebnis steht im Nachweisarchiv unter `zustaende/lazy-check/states-measurements.json`.
