# Runlane im Vergleich mit dem interaktiven Entwurf

Die folgende Auswertung dokumentiert den [Übungsbereich](https://github.com/porkus1990/runlane/tree/3f0aaa809373a9694b3638c9ca0b30a02d574e5e) vor der anschließenden Überarbeitung des angemeldeten Arbeitsbereichs. Die [frühere Auswertung](abnahme-ausbau.md) dokumentiert den Ausgangspunkt bei `976de2f`. Bereits verteilte Alpha-3-Archive enthalten diese späteren Änderungen noch nicht.

Für den angemeldeten Arbeitsbereich gilt die [gesonderte Live-Prüfung](abnahme-live.md).

## Ausprobieren

In der laufenden Web-App im Kontomenü **Arbeitsbereich mit Beispieldaten öffnen** wählen oder direkt `/practice/` aufrufen. Der Übungsbereich startet mit drei Projekten und neun Aufgaben in einem eigenen Browserdokument. Die Sprache der Bedienelemente folgt der App. Die Beispielaufgaben sind auf Deutsch.

1. Bei **Leere Suche erklären** die Beschreibung ergänzen, das Beispiel-Repository verbinden, den Runner zuweisen und den Start ausprobieren. Unter **Agenten** lassen sich neue Läufe pausieren.
2. Unter **Anmeldung vereinfachen** eine Rückfrage beantworten. Anschließend die Änderung im Board ansehen.
3. Bei **Höhenprofil verbessern** zwischen Vorher, Nachher und Änderungen wechseln. Das Ergebnis kann abgenommen oder zur Nachbesserung zurückgegeben werden.
4. Über **Integrationen** eine Beispielverbindung trennen und erneut herstellen. **Demo zurücksetzen** startet die Übung neu. Im Kontomenü führt **Demo verlassen** zurück zum regulären Arbeitsbereich.

Die Übung läuft in denselben React-Ansichten wie die angemeldete App. Die Daten bleiben im Arbeitsspeicher der Seite. Das Neuladen verwirft Änderungen. Im Übungsbereich stehen weder Anmeldedaten noch ein echtes Terminal zur Verfügung. Er lädt die Web-App vom eigenen Server und führt keine API-Anfragen, externen Verbindungen, kostenpflichtigen Läufe oder Änderungen an einem echten Repository aus.

## Was die Bildprüfung belegt

Die Originale [Runlane.html](reference/Runlane.html) und [Runlane-Mockups.pdf](reference/Runlane-Mockups.pdf) bleiben unverändert. Die [Anleitung](reference/README.md) beschreibt die Prüfungen und den Aufbau der Offline-Galerie. Die [Einzelliste](reference/praxis-states.csv) stellt die beiden Messreihen gegenüber.

| Messung | Ergebnis | Geprüfter Bereich |
|---|---|---|
| Hauptansichten gegen HTML | 14 von 14 pixelgleich | Reguläre App mit lokalen API-Testdaten |
| Hauptansichten gegen PDF | 10 von 10 pixelgleich | Eingebettete PNGs aus fünf Ansichten bei zwei Breiten |
| Interaktive Vorlage | 134 von 134 pixelgleich | Übungsbereich mit eigenen Beispieldaten, je 67 Fälle für Desktop und Mobilgeräte |

Die 134 Bildpaare schließen alle 38 früher abweichenden Zustände ein. Die [SHA-256-Prüfsummen](reference/praxis-checksums.csv) für Vorlage und App stimmen pro Bildpaar überein. Hauptansichten und interaktive Zustände überschneiden sich und werden getrennt gezählt. Chromium 156.0.8078.79 zeichnet die Zustände bei 1.440 × 940 und 390 × 844 CSS-Pixeln mit Pixeldichte 1,5, Sprache Deutsch und identischer Browserzeit. Für diese Prüfung verwenden beide Seiten Software-Rendering. Vor dem Vergleich müssen zwei aufeinanderfolgende Aufnahmen der App identisch sein. Die Prüfung zählt jede Abweichung ohne Masken und Farbtoleranz.

Für den Nachweis wurden die Desktop- und Mobilfälle getrennt erfasst. Nach der Korrektur der mobilen Suche lief die gesamte mobile Serie neu. Die betroffenen Desktop-Abläufe wurden mit der überarbeiteten Repository-Auswahl erneut geprüft. Nach der letzten Leistungsoptimierung in `c01743a` wurden 18 betroffene Desktop- und Mobilansichten erneut mit dem HTML verglichen. Auch die 18 neuen PNG-Dateien stimmen in jedem Byte mit denen der Galerie überein. Beim Trennen der GitHub-Beispielverbindung schwankte die erste Referenzaufnahme um 81 Pixel. Mit der Stabilitätsprüfung lieferte das unveränderte HTML dieselbe Datei wie die App.

Die ältere Messung ergab 96 pixelgleiche Zustände und 38 Abweichungen mit Testdaten für die angemeldete App. Für die exakte Darstellung der simulierten Schritte gibt es nun den Übungsbereich. Ein Beispiel ist die Schaltfläche **Verbindung simulieren**. Im angemeldeten Betrieb öffnet sich die Zugangsprüfung des jeweiligen Anbieters. Echte Kontoeinstellungen, Rechte, Bestätigungen und Modellläufe behalten ihre Funktion. Die Übereinstimmung der Übung belegt keine Live-Abnahme bei den Anbietern.

## Ladezeit und Vollständigkeit

Die Startseite fragt die für die Übersicht relevanten Karten mit `/api/workspace?view=overview` ab. Für Startseite und Posteingang mit Sitzungscookie weist der Server den Browser an, Sitzung, Projekte und Übersicht schon während des Ladens der Skripte anzufragen. Jede API-Anfrage durchläuft die reguläre Berechtigungsprüfung. Der Übungsbereich erhält keine solchen Ladehinweise. Die 1.000 SVG-Pfade der Startgrafik bleiben bei Datenaktualisierungen erhalten. Die Prüfung der Übersetzungskataloge läuft beim Produktionsbuild. Die Projektauswahl wird auf dem Server auf sichtbare, aktive Projekte beschränkt. Die API markiert ihre Antwort mit `no-store`. Nur versionierte JavaScript- und CSS-Dateien mit Inhaltskennung dürfen langfristig im Browsercache bleiben.

| Kennzahl | Ausgangspunkt | Nach Optimierung |
|---|---:|---:|
| Bedienbar in weniger als einer Sekunde | 90 von 100 | 99 und 98 von je 100 |
| 95. Perzentil | 1.289,2 ms | 643,7 und 700,8 ms |
| JavaScript-Dateien aus dem Startdokument, vor Kompression | 969.170 Byte | 764.201 Byte |
| Kartenantwort bei 1.000 ruhenden Karten aus dem Board-Test | 142.445 Byte, vollständige Kompaktliste | 11 Byte, leere Übersicht |

Die [Messwerte](reference/praxis-measurements.json) enthalten auch die früheren Zeitläufe mit 97 und 94 von 100 Aufrufen unter einer Sekunde. Die Tabelle bezieht sich auf die Wiederholungen nach der zusätzlichen Optimierung.

Der lokale Zeitlauf beginnt mit einer neuen Browser-Sitzung und navigiert dann 100-mal zur Startseite. Die beiden Erstaufrufe mit leerem Browsercache brauchten 1.029,8 und 1.056,9 ms. Beide lagen damit knapp über einer Sekunde. Gezählt wird erst, wenn Projektname und Status sichtbar sowie Filter und Board-Link bedienbar sind. Die Testdaten enthalten 1.000 Karten, 520 gespeicherte Läufe und ein weiteres Kontrollprojekt. Die Werte hängen von Rechnerlast und Cache ab. Die elf Byte umfassen nur die leere Kartenantwort. Aktive oder auffällige Karten vergrößern sie.

Die separate Board-Prüfung erfasste bei 100, 1.000 und 10.000 Karten dieselben IDs und dieselbe Reihenfolge wie die vollständige Abfrage. Von 100 Änderungen kamen 40 sofort und 60 nach dem Wiederverbinden an. Beim Entzug des Projektzugriffs verlor die bisherige Sitzung ihre Berechtigung. Auch nach erneuter Anmeldung blieb das Projekt gesperrt.

```sh
pnpm --filter @werkbank/web build
node scripts/measure-board.mjs
OVERVIEW_PHASE=timing node scripts/measure-overview.mjs
OVERVIEW_PHASE=live node scripts/measure-overview.mjs
```

Der Zeitlauf sollte separat ohne parallele Builds und Bildvergleiche laufen. Bei einer anderen Chromium-Installation lässt sich der Pfad mit `CHROMIUM_PATH` setzen.

## Weitere Prüfungen

79 gezielte Vitest-Fälle aus 15 Dateien und 15 unterschiedliche Playwright-Fälle einschließlich Ersteinrichtung bestanden. Die Sprachprüfung mit 96 Seitenaufrufen überschritt unter paralleler Last das Zeitlimit von drei Minuten. Im separaten Durchlauf ohne Trace-Aufzeichnung bestand sie in rund zweieinhalb Minuten mit denselben Prüfungen und demselben Zeitlimit. Geprüft wurden unter anderem der gesperrte Start, die Rechte im Posteingang, die mobile Suche, das Trennen einer Beispielverbindung, ungültige Vorschau-PNGs und die Bestätigung vor einem GitHub-Merge. Die Browser-Tests verwenden lokale Daten. Im angemeldeten Browser wurde jede der drei vorgeladenen Ressourcen genau einmal angefragt. Beim Wechsel in die Übung blieben diese Ladehinweise aus. Auch die Sprachumschaltung und die Bedienung mit vergrößerter Schrift und reduzierter Bewegung wurden geprüft. TypeScript, ESLint und die Formatprüfung wurden für die betroffenen Bereiche ausgeführt.

Der Docker-Neubau mit BuildKit und der anschließende Starttest gelangen lokal mit dem Anwendungscode von `20058ee`. Die später ergänzten Ladehinweise, die Optimierung der Startgrafik und die Prüfung der Übersetzungskataloge wurden am direkt gestarteten Server und am Web-Build geprüft. Für die Downloads wurde der CA-Speicher der Testumgebung als temporäres Build-Geheimnis bereitgestellt. Nach dem Abruf der Pakete liefen Installation und Kompilierung offline. Der Container lief als Benutzer mit UID 1000 ohne externes Netzwerk. Der Healthcheck und der Übungsbereich lieferten HTTP 200, die geschützte Übersicht ohne Anmeldung HTTP 401. Die gebaute JavaScript-Datei und das Runner-Paket waren vorhanden. Das Image wurde lokal geprüft und nicht in einer Registry veröffentlicht.

## Was für einen echten Pilotbetrieb fehlt

- Für jede zu prüfende Integration ein Testkonto mit widerrufbaren, möglichst engen Rechten sowie ein freigegebener Testbereich. Für Nachrichten und Warnungen werden erlaubte Testempfänger benötigt. Zugangsdaten gehören in die Kontoeinstellungen oder den Secret Store.
- Ein erreichbarer HTTPS-Testserver, ein freigegebenes Repository, der gewünschte Modellzugang und ein Kostenlimit für einen echten Lauf.
- Für die Abnahme von Einrichtung, Neustart und Wiederherstellung Zielgeräte mit Windows, WSL und macOS. Der manuelle [Paketworkflow](../.github/workflows/solo.yml) prüft Builds. Eine Herausgebersignatur erfordert einen eingerichteten Signierdienst.
- Fünf neue Testpersonen für die sechs Aufgaben im [Pilotprotokoll](solo-test.md). Die Ergebnisse, Modellkosten und Nacharbeit lassen sich erst mit diesen Daten bewerten.
