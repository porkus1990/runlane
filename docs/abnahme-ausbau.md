# Runlane für Solo und Team

Server 0.1.0-alpha.3 · Runner 0.5.0 · Protokoll 1 · Branch `feature/runlane-workspace`

**Freigabeempfehlung**  Die lokale Linux-Alpha eignet sich zum Ausprobieren mit vertrauenswürdigen Testprojekten. Die vollständige visuelle Abnahme, die Prüfung an echten Zielgeräten und die Freigabe für den Produktivbetrieb stehen aus.

## Stand gegenüber Alpha 2

| Bereich | Ergebnis |
|---|---|
| Hauptansichten | 14 HTML-Vergleiche und 10 PDF-Vergleiche bei 390 und 1.440 Pixeln in zwei Durchgängen ohne abweichende Pixel. |
| Interaktive Zustände | Von 134 Vorlagen stimmen jetzt **96** pixelgenau überein. Zuvor waren es 45. 38 Bildpaare weichen ab. |
| Datenmenge | Bei 1.000 Karten zusammen 456.039 statt 1.073.928 Bytes für Board, Arbeitsbereich und Zähler. Das spart **57,54 Prozent**. |
| Ausführung | Der gekoppelte Runner hat ein eigenes Konto. Start, Anmeldung und Aktualisierung sind je Plattform beschrieben. |
| Team | Freigaben berücksichtigen Projektrollen. Unklare externe Aktionen müssen vor einem erneuten Versuch geklärt werden. |

## Einstieg

Unter Linux x64 das Archiv in einen neuen Ordner entpacken und dort `./runlane start` ausführen. Daten und Programm liegen getrennt. Das Archiv ist unsigniert. Die Prüfsumme bestätigt die Datei, eine Herausgebersignatur steht aus. Die Anleitung in `docs/solo-install.md` beschreibt Anmeldung, Runner und Autostart.

Für ein Team verwaltet ein zentraler Server die Daten in SQLite auf lokaler Platte. Die Web-App spricht mit diesem Server. Getrennte Runner führen Aufträge in den zugewiesenen Projekten aus. Der eingebaute Runner bleibt standardmäßig deaktiviert.

## So liest sich der Bildvergleich

Die Galerie enthält die Originalaufnahmen und eine Differenzansicht. Jedes Bild lässt sich vergrößern. Die App lief mit reproduzierbaren Beispieldaten. Der Test zählt jeden abweichenden Pixel. Die Hauptansichten verwenden die Seitenhöhen der Vorlage, die Zustandsprüfung feste Fensterhöhen. Die beiden Zahlen dürfen daher nicht addiert werden.

Die größten Unterschiede betreffen Kontorechte und Einstellungen. Weitere Details stehen in der Einzelliste. Die 134 Zustände stammen aus einem gemeinsamen Build. Nach der Aufteilung der JavaScript-Dateien schwankte die Desktop-Prüfansicht in einer Stichprobe erneut um vier Pixel. Die Hauptansichten wurden mit dem ausgelieferten Build gemessen.

# Arbeit mit externen Diensten

Unter **Einstellungen** lassen sich fünf Bereiche durchsuchen. Posteingang, Vorschläge und Freigabeaktionen berücksichtigen die Projektrolle. Die Rechte prüft der Server für die jeweilige Aktion erneut.

## Was die Verbindungen können

| Dienst | In Runlane verfügbar |
|---|---|
| GitHub App | Ausgewählte Repositories freigeben, Issues als Entwurf übernehmen und normale Code-Läufe bis zum Pull Request ausführen. Für Cloud-Ausführung und das Anlegen neuer Repositories gelten die bisherigen Zugangswege. |
| n8n Cloud und Webhooks | Projektbezogene Ereignisse zustellen, fehlgeschlagene Zustellungen erneut versuchen und eingehende Entwürfe übernehmen. |
| Linear und Jira Cloud | Ein Ticket prüfen, als Karte übernehmen und gezielt aktualisieren. Bei Konflikten bleibt die Entscheidung beim Nutzer. Ein Ergebnis mit PR-Link kann zurückgemeldet werden. |
| Sentry | Eine Fehlergruppe mit Status, Häufigkeit und letztem Auftreten als Karte übernehmen. Rohereignisse und Stacktraces bleiben beim Anbieter. |
| Slack und Teams | Nach Vorschau und Freigabe in einen vorhandenen Thread antworten. Betriebswarnungen über eigene Webhooks aktivieren. |
| Drive, Docs und Notion | Eine freigegebene Quelle gezielt lesen und ihre Berechtigung erneut prüfen. Drive unterstützt Text, Markdown und CSV. Docs liest den ersten Tab, Notion Textblöcke der obersten Ebene. |
| Gmail und Kalender | Der Katalog prüft die erforderlichen Google-Rechte je Plugin. Ein reiner Drive-Zugang genügt dafür nicht. |

## Grenzen und Wiederanlauf

Übernommene Tickets landen ohne automatischen Start im Ideenbereich. Die Aktualisierung geschieht auf Anforderung. Der Tracker führt den Ticketstatus, Runlane die Arbeitsspalte. Das ist keine fortlaufende Spiegelung ganzer Projekte.

Bei vorgeschriebener unabhängiger Freigabe entscheidet eine zweite berechtigte Person. Nach einem Verbindungsabbruch kann der Empfänger eine Nachricht bereits erhalten haben. Runlane speichert den offenen Vorgang und sperrt die Wiederholung bis zur Klärung. Bei unterbrochenen Shell- und Git-Aktionen ist ebenfalls zu prüfen, was bereits ausgeführt wurde.

Die Funktionen wurden mit lokalen Anbieterantworten geprüft. Für jeden Live-Test sind ein freigegebener Testbereich, passende Konten und eine kontrollierte erlaubte und verweigerte Aktion erforderlich. Die genauen Rechte und Grenzen stehen in `docs/integrations.md` und `docs/quellen-und-versand.md`.

# Prüfung und Freigabe

## Automatisierte Nachweise

739 von 744 Vitest-Fällen bestanden. Zwei davon erreichten unter Last ihr Zeitlimit und bestanden im Nachlauf. Fünf Tests für externe Werkzeuge blieben aus. Alle 81 Browserfälle bestanden einschließlich der Nachläufe. TypeScript, ESLint, Paketprüfung, Warnmeldungen und Pilotformular wurden separat geprüft.

Bei 1.000 Karten waren 90 von 100 Aufrufen in unter einer Sekunde bedienbar. Das Ziel von 95 wurde verfehlt. Der Versuch mit gemeinsamem Zähler erreichte nur 65 und wurde verworfen. Bei 3.600 lokalen API-Vorgängen reichte je eine Anfrage. Nach einer Unterbrechung erschienen alle 60 verpassten Änderungen. Nach Rechteentzug waren keine Projektkarten mehr sichtbar.

Die Web-App lädt unter anderem Projektboard, Hilfeseiten und Markdown-Editor bei Bedarf. Der größte einzelne JavaScript-Block im Web-Build umfasst 334,47 kB vor Kompression. Beim Seitenstart werden mehrere Dateien geladen.

## Installation und Wiederherstellung

Das Linux-x64-Paket mit Node.js 24.22.3 bestand den Starttest. Beim Upgrade vom echten Alpha-2-Paket mit temporärer Signatur stellte die bisherige Kommandozeile nach einem simulierten Abbruch die Sicherung wieder her. Spätere Änderungen blieben getrennt erhalten.

Der Docker-Neubau scheiterte am Speicherplatz. Mit der bisherigen Laufzeit und dem neuen Programmstand gelangen Upgrade, erzwungener Neustart und Rückkehr zur Sicherung. Je 200 Anfragen bestätigten die Kartenzahl.

## Vor einer allgemeinen Freigabe

1. **Darstellung**  Die verbliebenen Abweichungen anhand der Einzelliste prüfen. Für Abläufe, in denen der Prototyp nur eine Simulation beschreibt, braucht es eine Gestaltung für echte Berechtigungen und Bestätigungen.
2. **Geräte**  Windows, WSL und macOS einschließlich eingeschränktem Runner-Konto, Anmeldung, Neustart, Autostart und Rückkehr zur vorherigen Version auf den Zielsystemen testen. Für die Verteilung mit Herausgeberschlüsseln signieren.
3. **Betrieb**  Mit echten Testkonten Berechtigungen, Entzug, Versand, Warnungen und Wiederanlauf am vorgesehenen HTTPS-Server prüfen. Externe Dienste und Produktivdaten wurden in diesem Durchgang nicht verändert.
4. **Praxistest**  Einen echten Modelllauf im freigegebenen Projekt und sechs Aufgaben mit fünf neuen Personen auswerten. Das lokale Pilotformular importiert und exportiert das Protokoll. Fehlende Ergebnisse bleiben offen. Ohne diese Daten ist keine Aussage über Kosten, Nacharbeit oder Erfolgsquote möglich.

Der Vergleich bezieht sich auf den lokalen Ausbau seit `8ed8918`. Quellcode, Patch, Messwerte, Bildpaare und das leere Pilotformular sind gesondert abgelegt. Es erfolgte keine Veröffentlichung.
