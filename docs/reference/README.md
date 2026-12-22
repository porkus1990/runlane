# Abnahmevorlagen

`Runlane.html` und `Runlane-Mockups.pdf` sind die unveränderten Originale. Das HTML enthält Inter, die Symbole und alle Beispieldaten. Die PDF enthält zehn PNGs für die ersten fünf Ansichten. Posteingang und Agenten sind nur im HTML enthalten. Eine Abweichung zwischen den Vorlagen ist ein Befund und darf nicht durch Überschreiben des Originals verschwinden.

## So lässt sich der Vergleich wiederholen

Zuerst die Abhängigkeiten installieren und die Web-App bauen. Die Vergleiche laufen ohne Anmeldedaten und ohne externen Netzwerkzugriff. Für ein lokal installiertes Chromium kann `CHROMIUM_PATH` gesetzt werden.

```sh
pnpm --filter @werkbank/web build
node scripts/compare-workspace.mjs
python3 scripts/compare-reference-pdf.py
node scripts/reference-states.mjs
```

Der zweite Vergleich benötigt Python 3, PyMuPDF und Pillow. Als Eingabe dienen die im ersten Schritt entstandenen Bilder. Der PDF-Test öffnet die eingebetteten PNGs aus dem Original und prüft deren Abmessungen sowie jeden RGB-Wert gegen die Web-App und das HTML. Seitenbeschriftungen und Ränder der Präsentation gehören nicht zur App.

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

`scripts/reference-states.mjs` führt die Aktionen im interaktiven Entwurf aus. Unter `test-results/reference` enthält `states.json` die exakten Aktionsfolgen, Dialogtitel, Fenstergrößen und Dateien. 68 Fälle ergeben 134 Bilder. Die eingeklappte Seitenleiste gilt nur für Desktop und das mobile Menü nur für Mobilgeräte. Die 134 Bilder schließen die Grundansichten in fester Fensterhöhe ein. Sie sind keine zusätzlichen bestandenen Vergleiche.

Für die noch fehlenden App-Paare zuerst Start- und Prüfentscheidungen mit denselben Daten erfassen, dann Rückfragen, die übrigen Aufgaben und die neun Integrationen. Die Vorlage simuliert beispielsweise das Verbinden eines Kontos ohne Zugangsdaten. Die App muss weiterhin eine echte Berechtigungsprüfung durchführen. Solche Unterschiede einzeln dokumentieren und zur Abnahme vorlegen.
