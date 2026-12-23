# Runlane · Zwischenabnahme der ersten beiden Phasen

Implementierung `ef38db4` auf `feature/runlane-workspace` · [Plan](umsetzungsplan.md) · [Vorlagen und Testbefehle](reference/README.md) · [Erstanalyse und frühere Messung](gesamtanalyse.md)

**Die sieben Hauptansichten bestehen den Bildvergleich.** Für weitere Dialoge und Zwischenzustände liegen die Vorlagen vor. Die vollständige visuelle Abnahme und die Freigabe für produktive Schreibzugriffe stehen noch aus.

## Wie nah ist die App am Entwurf?

Jede Zahl nennt die Anzahl unterschiedlicher Bildpunkte. Messung mit Chromium 156.0.8078.79, Inter, deutscher Sprache und Pixeldichte 1,5. Die Original-PDF enthält nur die ersten fünf Ansichten. Die Spalte rechts vergleicht ihre eingebetteten PNGs direkt mit der App.

| Ansicht | Desktop vorher | Desktop jetzt | Mobil vorher | Mobil jetzt | PDF, beide Breiten |
|---|---:|---:|---:|---:|---:|
| Übersicht | 244 | 0 | 1.803 | 0 | 0 |
| Start vorbereiten | 132 | 0 | 2.099 | 0 | 0 |
| Ergebnis prüfen | 53.887 | 0 | 45.610 | 0 | 0 |
| Board | 926 | 0 | 763 | 0 | 0 |
| Integrationen | 2.073 | 0 | 91 | 0 | 0 |
| Posteingang | 14 | 0 | 48 | 0 | – |
| Agenten | 137 | 0 | 54 | 0 | – |

Zwei vollständige Durchläufe lieferten bytegleiche App-, Vorlagen- und Differenzbilder. Im Stand `3110d25` wichen 107.881 Bildpunkte ab. Jetzt sind alle 29.085.750 Bildpunkte sowie Lage und Größe von 282 Bereichen im vollständigen Vergleich identisch. Bei der mobilen PR-Prüfung entfielen 45.610 abweichende Pixel und 0,55 CSS-Pixel Versatz. Die Vorschau berücksichtigt das Seitenverhältnis und bei passender Auflösung die physische Pixelgrenze.

Die Messung verwendet feste Beispieldaten. Die App rendert die Seiten selbst. Das Höhenprofil stammt als Testdatei aus dem Mockup. Für den Funktionstest liefert ein simulierter Pull Request zwei getrennt erzeugte Bilder. Bei einer defekten oder fehlenden Datei bleibt der Diff lesbar. Reale Daten, andere Schriftversionen, Auflösungen und Browser können andere Bilder ergeben. Teilweises Neuzeichnen in Chromium hatte noch einzelne Farbunterschiede an SVG-Kanten erzeugt. Deshalb zeichnet der Test beide Seiten vollständig neu und vergleicht stabil gerenderte Bilder ohne Toleranz.

## Was hat sich gegenüber der Erstanalyse geändert?

| Paket | Nachgewiesen | Noch offen |
|---|---|---|
| 01 · Vorlagen | Original-HTML und PDF versioniert. 68 Fälle, 134 Referenzbilder, davon 37 mit offenen Dialogen. | Die zusätzlichen Zustände mit echten App-Bildern und Differenzen paaren. |
| 02 · Darstellung | 14 HTML-Vergleiche, zehn PDF-Vergleiche, Bildwechsel und Fehlerfall. | Weitere Dialoge und Zwischenzustände. Visuelle Abnahme der gesamten Anwendung. |
| 03 · Start | Manueller Start und Spaltenregel teilen die Prüfung. Zwei gleichzeitige Anfragen erzeugen einen Lauf. Pause, Budget, fehlender Runner und Belegung sind unterscheidbar. | Gemischte Last mit mehreren echten Runnern im Pilotprojekt. |
| 04 · Wiederholung | Das serverseitige Plugin-Gateway reserviert externe Vorgänge vor der Ausführung. Verlust einer Bestätigung sperrt Wiederholung bis zum manuellen Abgleich. Bestätigte identische Aufrufe bleiben in der Versuchskette gesperrt. | Anbieterseitige Belege, direkte Shell-Aktionen und Git-Push gesondert absichern. Ein neuer unabhängiger Auftrag ist eine neue Versuchskette. |
| 05 · PR-Freigabe | Tests gelten für dieselbe PR-Adresse und Revision. Änderungen an Commit, Zielbranch, Checkstatus oder Akzeptanzkriterien verhindern veraltete Abnahmen. Abnahme und Merge bleiben getrennt. | Geschützten Branch und Pflichtprüfungen in einem echten Test-Repository erproben. GitHub sichert den erwarteten Head beim Merge atomar, den Zielbranch prüft Runlane unmittelbar davor. |
| 06 · Rollen | Projektgrenzen, Rollen, Sitzungsentzug, Ereignisfilterung und Runner-Tokens lokal geprüft. Unabhängige Freigabe für externe Agentenaktionen pro Projekt möglich. | Zwei reale Arbeitsumgebungen, technische Auslöser ohne persönliche Identität und unabhängige Sicherheitsprüfung. |
| 07 · Zugänge | Späte Antworten dürfen ersetzte Zugänge nicht bestätigen. Der Verbindungsdialog zeigt Prüfzeit und Umfang der Leseprüfung. | Vollständige Anzeige von Ziel und Inhalt vor dem Versand pro Dienst. Widerruf, Aufbewahrung und Exporte mit echten Testkonten prüfen. Keine neuen produktiven Konnektoren freigegeben. |
| 08 · Wiederherstellung | Verschlüsseltes Archiv, Kaltstart mit getrenntem Schlüssel, Wiederanlauf nach Abbruch und Rückkehr zum Snapshot erprobt. Alarmregel für verlorene Aufträge ergänzt. | Alarmzustellung, Ausfallzeit und zulässigen Datenverlust in der Zielumgebung verifizieren. |

## Entscheidungen für den Pilotbetrieb

- **GitHub-Checks sind standardmäßig Pflicht**, auch in bestehenden Projekten. Das Besitzerkonto kann fehlende Checks für ein Projekt ausdrücklich zulassen. Fehlgeschlagene oder laufende Prüfungen blockieren weiterhin.
- **Unabhängige Freigabe ist optional** und zunächst aus. Bei aktivierter Regel darf ein Benutzer, der den Lauf oder einen Vorgänger eingereiht hat, die betroffene externe Aktion nicht selbst genehmigen. Das ist keine umfassende Trennung aller Rollen.
- **Unbekannte externe Wirkung sperrt die Wiederholung.** Das Besitzerkonto prüft den Vorgang beim Anbieter. Bis zur Klärung bleibt er offen. Ein manueller Abgleich wird protokolliert.
- Die Aufbewahrung des Audit-Protokolls bleibt über `WERKBANK_AUDIT_RETENTION_DAYS` konfigurierbar. Ohne Wert erfolgt keine automatische Löschung. Eine verbindliche Frist braucht die betrieblichen Vorgaben.

## Tests und Betrieb

- 704 automatisierte Tests bestanden. Fünf optionale Tests mit echten Diensten oder lokalem Terminal übersprungen. 77 Browsertests bestanden. 23 relevante Browsertests nach den letzten UI-Änderungen erneut bestanden. Wiederholungen sind nicht addiert.
- TypeScript, ESLint, Prettier und Web-Build erfolgreich. Die Warnung über große JavaScript-Dateien bleibt bestehen.
- Verschlüsseltes Testarchiv mit falschem Schlüssel abgewiesen, mit passendem Schlüssel erfolgreich wiederhergestellt. Eine weitere Probe startete eine leere Instanz mit Datenbank, Anhang, Testzugang und separat gesichertem Git-Repository. Ohne Anmeldung blieb der Zugriff gesperrt. Das ungeklärte Ereignis überstand den Neustart und der Lauf ließ sich erst nach Abgleich wiederholen. Im letzten Einzeltest waren Anmeldung nach 211 ms und abgeschlossener Testlauf nach 1.130 ms möglich. Diese Zeiten gelten nur für das kleine lokale Beispiel.
- Zwei lokale Docker-Images mit Anwendungscode aus `3110d25` und dem P0-Zwischenstand. Für beide Builds wurden die korrigierten Leserechte des Anwendungsbenutzers verwendet und die vorhandene CA-Liste temporär eingebunden. Die Zertifikatsprüfung blieb aktiv. Das Update lief mit synthetischen Daten ohne ausgehende Netzwerkverbindung. Die letzten visuellen Anpassungen wurden im Web-Build geprüft.

| Docker-Probe | Zeit bis zur Bereitschaft | Karten | Board-Abrufe | 95. Perzentil |
|---|---:|---:|---:|---:|
| Vorheriger Stand | 25 s | 100 | – | – |
| Update | 62 s | 100 | 200 | 229 ms |
| Neustart nach erzwungenem Abbruch | 29 s | 101 | 200 | 103 ms |
| Vorherige Version und passender Snapshot | 31 s | 100 | 200 | 102 ms |

Zehn parallele Clients prüften pro Phase je 20 Antworten. Beim Abbruch ging keine bestätigte Karte verloren. Beim Rückweg fehlte erwartungsgemäß die eine nach dem Snapshot angelegte Karte. Vor einem realen Rückweg müssen Änderungen seit der Sicherung erfasst und externe Wirkungen abgeglichen werden.

**Nächste Abnahme** · Zuerst Startdialoge, Rückfragen und PR-Entscheidungen mit der App paaren. Parallel den kontrollierten Zwei-Projekt-Test und den Abgleich beim Anbieter durchführen. Phasen 3 und 4 bleiben gemäß Plan offen.
