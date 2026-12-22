# Runlane – Produkt, Technik und Betrieb im Vergleich

Vergleich des Arbeitsbereichs im Branch `feature/runlane-workspace` mit der Erstanalyse zu `501af31`. Die Messwerte stammen aus einem lokalen Build mit Beispieldaten.

Der [Umsetzungsplan](umsetzungsplan.md) ordnet die offenen Punkte in 16 Arbeitspakete mit Abhängigkeiten und Abnahmekriterien.

Der [Abnahmebericht der ersten beiden Phasen](abnahme-p0.md) ergänzt diese Bestandsaufnahme um die neuen Messungen und Tests zum Stand `a4457ce`. Die folgenden Werte bleiben als Ausgangsstand erhalten.

## 1. Wann kann ich Runlane vertrauen?

Der größte Fortschritt ist sichtbar, wenn etwas schiefgeht. Ein verhinderter Start bleibt auffindbar. Für ein Team zählt als Nächstes, ob jede angezeigte Entscheidung zu einer belegbaren Aktion führt.

### Ausgangslage · 501af31

Bei FAHRPLAN-1 fehlten Beschreibung und Repository. Die Karte stand in Umsetzung, kein Lauf war aktiv und die Übersicht meldete Entwarnung. Die erste Analyse dokumentierte diesen Widerspruch auf Seite 1.

### Nach der Umsetzung

Runlane speichert einen verhinderten Start als Ereignis. Eine entsprechende Testkarte zeigt nach der Navigation auf Übersicht, Board und im Posteingang denselben Hinweis. Die Detailseite führt zu Beschreibung, Repository und Runner.

### Was das Produkt leisten sollte

Ein kleines Entwicklungsteam mit eigener Infrastruktur soll einen Auftrag abgeben, Hindernisse erkennen und eine konkrete Änderung verantworten können. Mein Vorschlag für den Pilotbetrieb ist ein Team, ein vertrauenswürdiges Repository und ein abgegrenzter Runner.

### Größtes verbleibendes Risiko

„Verbunden“ kann eine erfolgreiche Profilabfrage bedeuten. „Abgenommen“ kann auch ohne CI-Nachweis entstehen. Und ein wartender Auftrag kann in der Spalte Umsetzung liegen. Diese drei Begriffe brauchen für jeden Anwendungsfall eindeutige Belege.

### Freigabeempfehlung

Ein begleiteter Test mit Beispieldaten ist sinnvoll. Für unbeaufsichtigte Abläufe mit Schreibrechten fehlen noch der aktuelle Live-Nachweis, eine verbindliche Regel für fehlende Checks und der Nachweis, dass Wiederholungen externe Aktionen nicht doppelt auslösen.

**Nächster Nachweis**

Das Pilotziel reicht von einem echten Issue bis zum geprüften Pull Request. Dabei einen blockierten Start, eine Rückfrage, einen neuen Commit und einen Verbindungsentzug gezielt durchspielen.

*Erstanalyse S. 1 und 5 · apps/server/src/modules/workspace.ts · e2e/workspace.spec.ts*

## 2. Sechs Abnahmetests im Vergleich

Die Nummern entsprechen Seite 5 der ersten Analyse. Ein bestandener Teiltest belegt den jeweiligen Schritt. Für die vollständige Freigabe müssen alle genannten Bedingungen zusammen erfüllt sein.

### 01   Start  ·  im Kern behoben

Der Browserfall PORTAL-3 prüft die Verschiebung, den dauerhaften Hinweis und das Ergänzen der Beschreibung. Noch als kombinierter Test nötig sind manueller Start und Verschieben mit gleicher Ursache sowie genau ein Lauf nach gleichzeitiger Korrektur.

### 02   Warten  ·  teilweise

Die Zählung laufender Arbeit schließt die Warteschlange aus. Der Karteneditor kennt Auslastung, Offline-Status, Pause und Budget. Auf der Übersicht fehlt der konkrete Grund je wartendem Lauf. Prüfen, dass der Grund bei Übernahme sofort verschwindet.

### 03   Fehler  ·  teilweise

Fehler und Zeitüberschreitungen erscheinen auch ohne Blockiert-Spalte, solange die Karte offen ist. Bei Runner-Verlust gibt es einen Folgeversuch. Mit eigenen Spalten prüfen, dass ein Erfolg den Alarm entfernt und beide Versuche nachvollziehbar bleiben.

### 04   Team  ·  teilweise

Der Server filtert nach sichtbaren Projekten. Projektzugriff allein sagt wenig darüber aus, wer antworten oder entscheiden kann. Entwicklung und Prüfung mit getrennten Konten, Tastatur und 390 Pixel Breite durch den gesamten Ablauf führen.

### 05   Prüfung  ·  teilweise

Bei der Abnahme prüft Runlane Commit, Zielbranch, URL und Checks erneut. Kommentare und Nachbesserung sind möglich. Eine Regel für fehlende CI und ein Beleg je Akzeptanzkriterium fehlen.

### 06   Ereignisse  ·  offen

Git-Webhooks und Zugangstests decken einen Teil ab. Für allgemeine Ereignisse fehlen ein Zustellprotokoll und der Endtest mit Doppellieferung, Entzug und genau einem Entwurf ohne automatischen Lauf.

**Nächster Nachweis**

Für jeden Test dieselbe Karten-ID nach Neuladen auf Board, Detailseite und Übersicht vergleichen. Anschließend den Ereignisverlauf und die Anzahl realer Seiteneffekte prüfen.

*apps/web/src/board/workspace.ts · apps/server/src/runs/service.ts · apps/server/src/modules/git.ts*

## 3. Wie schnell gelingt der erste Lauf?

Die erste Analyse maß im alten Editor „Lauf starten“ bei y = 875 auf einem 757 Pixel hohen Bildschirm. Der neue Arbeitsbereich bietet einen kürzeren Weg. Der bisherige Editor und der Einrichtungsassistent bleiben eigene Aufgaben.

### Aufgabe und Navigation

Übersicht, Posteingang und Board führen in die Aufgabe. Die Startvorbereitung zeigt die nächste fehlende Angabe. Im Projekteditor bleiben die erweiterten Felder. Erneut bei 1.180 × 757 messen, ob die wichtigste Aktion ohne Scrollen erreichbar ist.

### Ersteinrichtung

Der Assistent setzt den Runner weiter vor das erste Projekt. Zuerst Projekt und Repository anlegen, dann einen projektgebundenen Runner anbieten. Globalen Zugriff ausdrücklich auswählen lassen. Ein Testlauf soll Branch, Anmeldung, Werkzeuge und Ergebnis prüfen.

### Einstellungen

Die erste Analyse zählte 15 Abschnitte auf 7.569 Pixeln. Agenten und Integrationen haben jetzt direkte Einstiege. Die lange Einstellungsseite bleibt. In Konto und Team, Agenten und Limits, Integrationen, Automatisierung sowie Betrieb gliedern und durchsuchbar machen.

### Mobil und Barrierefreiheit

Die feste Navigation und die Prüfaktionen sind mobil erreichbar. Der Rückweg aus der Prüfung setzt den Fokus auf den Auslöser. Zusätzlich mit Bildschirmleser, Bildschirmtastatur, 200 Prozent Zoom und langen Meldungen testen. Die helle Referenzgestaltung braucht einen eigenen Kontrasttest.

### Sprache und Zuständigkeit

„Neue Läufe pausieren“ beschreibt die Wirkung besser. „Demo zurücksetzen“ öffnet eine separate Simulation. Für reale Projekte wäre „Demo öffnen“ verständlicher. Prüfende sollten direkt sehen, welche Entscheidung ihnen tatsächlich erlaubt ist.

**Nächster Nachweis**

Die Ziele aus der Erstanalyse bleiben ungemessen. Vier von fünf neuen Personen sollen ohne Hilfe starten. Alle fünf sollen binnen zehn Sekunden erkennen, ob und warum eine Aufgabe steht.

*Erstanalyse S. 2–3 · apps/web/src/routes/welcome.tsx · routes/settings.tsx · e2e/card-merge.spec.ts*

## 4. Was die Dienste heute können

Der Katalog enthält neun Karten. Für sechs davon kann Runlane Zugangsdaten speichern, prüfen und löschen. Eine erfolgreiche Leseprobe sagt wenig über die Berechtigung für eine bestimmte Datei, ein Ticket oder eine Aktion aus.

### GitHub  ·  zuerst vertiefen

Issues, Pull Requests, Checks, Kommentare und Merge haben bereits Produktfunktionen. Der Zugang nutzt Tokens. Eine GitHub App mit Repository-Auswahl, Rechteanzeige und Entzugstest bleibt die erste Empfehlung. Für GitLab und Gitea oder Forgejo die benötigten Abläufe gesondert belegen.

### n8n Cloud  ·  nur Zugang geprüft

Eine Workflow-Liste prüft den Schlüssel. Für echte Automation als Nächstes signierte Auslieferung von Rückfragen, Fehlern und Prüfungen mit Ereignis-ID, Wiederholung und Protokoll bauen. Eingehende Daten dürfen zunächst nur Entwürfe erzeugen.

### Linear und Jira Cloud  ·  nur Profil geprüft

Ein Ticket auswählen, dauerhaft mit einer Karte verknüpfen und PR sowie Ergebnis zurückmelden. Ein System führt den Status. Erst nach Konflikttests in beide Richtungen schreiben. Mit dem im Pilotteam genutzten Dienst beginnen.

### Sentry  ·  nur Organisationen geprüft

Eine Fehlergruppe soll genau eine Aufgabe erzeugen. Version, bereinigte Fehlermeldung und Reproduktionsschritte übernehmen. Einen erneuten Fehler nach dem Deployment an derselben Karte vermerken.

### Google und Notion  ·  unterschiedlicher Umfang

Gmail und Kalender nutzen vorhandene Plugins und OAuth-Rechte. Drive prüft ein zeitlich begrenztes Token ohne Erneuerung. Notion prüft die Bot-Identität. Es fehlen die Auswahl einzelner Quellen, Versionsbezug und Rechteprüfung beim erneuten Abruf.

### Kommunikation und weitere Lücken

Web Push, ntfy, SMTP und das Plugin-System bestehen. Slack oder Teams fehlen als direkter Rückkanal. Entscheidungen im angemeldeten Runlane öffnen. Für Microsoft-Umgebungen haben Teams, Azure DevOps und Graph Vorrang. Docs und Confluence je nach Bedarf ergänzen.

**Nächster Nachweis**

Im Katalog pro Dienst die letzte Prüfung, die getesteten Rechte und die tatsächlich nutzbaren Aktionen nennen. Abgelaufene Zugänge brauchen einen sichtbaren Weg zur erneuten Anmeldung.

*Erstanalyse S. 4 · apps/server/src/connections/workspace.ts · issues/service.ts · docs/alpha-status.md*

## 5. Was passiert bei einem Ausfall?

Eine verlässliche Agentenplattform muss zwischen einem verhinderten Start, einem übernommenen Auftrag, einem wartenden Menschen und einem endgültigen Fehler unterscheiden. Jeder Übergang braucht eine überprüfbare Ursache.

### Zuteilung und Kosten

Der Server vergleicht Projekt, Runner und Ausführer. Pause und verbrauchtes Tagesbudget verhindern neue Übernahmen. Laufende Arbeit kann weiter Kosten verursachen. Die gemeldeten Ausgaben können verzögert oder unvollständig sein. Restbudget und noch unbekannte Kosten getrennt zeigen.

### Wiederanlauf

Verliert der Server einen Runner, kann er den Auftrag einmal erneut einreihen. Bei rein lokaler Arbeit ist das nützlich. Nach einer externen Aktion muss er zuerst deren Ergebnis abfragen. Pro externem Vorgang eine stabile ID speichern und nach einem Verbindungsabbruch prüfen, was bereits geschah.

### Rückfragen

Die neue Detailseite zeigt freie Antworten. Bei Stichwörtern zu Google und Anmeldung schlägt sie zwei feste Antworten vor. Dadurch können fachlich unpassende Optionen erscheinen. Antwortmöglichkeiten künftig strukturiert vom Agenten liefern lassen und vor dem Senden bearbeitbar halten.

### Abnahme und Merge

Die Abnahme verschiebt die Karte nach Bestätigung in eine Abschlussspalte. Der Pull Request bleibt offen. Bei fehlenden Checks ist eine Abnahme möglich. Projektweise festlegen, wann CI zwingend ist. Eine Ausnahme braucht einen begründeten Eintrag.

### Beweiskette

Der Bericht verbindet Informationen aus dem letzten Lauf mit Daten des aktuellen Pull Requests. Wenn sich der Commit ändert, müssen ältere Testergebnisse als solche erkennbar sein. Ergebnisse, Screenshots und offene Kriterien an denselben Stand binden und den Freigebenden dokumentieren.

**Nächster Nachweis**

Eine Probe gezielt nach der externen Aktion unterbrechen. Nach Neustart müssen genau ein Ergebnis, die Versuchshistorie und der korrekte Kartenstatus sichtbar sein.

*apps/server/src/runs/service.ts · modules/git.ts · apps/web/src/components/card/ReviewPage.tsx*

## 6. Wer darf welche Aktion auslösen?

Projektrollen und ein Zugangstresor sind vorhanden. Für mehrere Teams entscheidet die Trennung von Runnern, Daten und externen Berechtigungen darüber, welche Aufgaben sich sicher delegieren lassen.

### Vertrauensgrenze

Ein Git-Worktree trennt Arbeitsstände. Prozesse können die Rechte ihres Hosts nutzen. Für den Pilotbetrieb getrennte Runner mit minimalen Rechten, projektgebundene kurzlebige Tokens und getrennte Hosts je Vertrauensbereich einsetzen. Alte globale Tokens beim Upgrade einzeln ersetzen.

### Identität und Freigabe

Passwörter, OIDC und Projektrollen sind dokumentiert. Entwicklung kann Aufgaben ausführen, Prüfung kann Freigaben entscheiden. Abnahme und Merge bleiben beim Besitzer. Für sensible externe Aktionen eine zweite Person verlangen. Gruppenabgleich und automatischen Rechteentzug für größere Installationen planen.

### Datenabfluss begrenzen

Bereits Titel, Rückfragen, Protokolle und Screenshots können vertrauliche Informationen enthalten. Die Übersicht übernimmt kurze Auszüge. Vor jedem externen Versand Ziel, Daten und Projektzugriff prüfen. Aufbewahrung, Löschung sowie den Zugriff auf Exporte und Sicherungen festlegen.

### Zugangswechsel

Die Prüfung ruft einen Dienst asynchron auf und schreibt anschließend den Status. Bei zeitgleichem Tokenwechsel könnte ein altes Prüfergebnis den neuen Zustand überschreiben. Das ist ein Befund aus dem Code. Mit verzögerter Testantwort nachstellen und die Speicherung an dieselbe Version des Zugangs binden.

### Plugins und Ereignisse

Plugins und ihre Abhängigkeiten vor Freigabe prüfen, Versionen festhalten und die erlaubten Werkzeuge einschränken. Eingehende Texte als fremde Daten behandeln. Für schreibende Aktionen den genauen Inhalt vorab anzeigen und die Entscheidung protokollieren.

**Nächster Nachweis**

Vor echten Kundendaten die Grenzen mit zwei Projekten und getrennten Rollen nachweisen. Beim Entzug müssen Sitzung, API, laufende Aktualisierungen und direkte Links erneut geprüft werden.

*SECURITY.md · docs/enterprise.md · apps/server/src/auth/access.ts · connections/service.ts*

## 7. Was bei mehr Projekten zuerst zählt

Der bestehende Aufbau reicht für einen kontrollierten Pilotversuch. Eine belastbare Kapazitätsgrenze wurde hier nicht gemessen. Die nächsten Messungen sollten die tägliche Arbeit und einen realen Wiederanlauf abbilden.

### Datenbank und Aktualisierung

Die projektübergreifende Abfrage liefert alle nicht archivierten Karten der sichtbaren Projekte mit Zusatzinformationen. Ereignisse können neue Abfragen auslösen. Laufzeiten, Datenmenge und SQLite-Wartezeit mit 100, 1.000 und 10.000 Karten messen. Danach Filter, Indizes und seitenweise Abfragen anhand der Messung priorisieren.

### Konsistenz

Die Übersicht zählt aus den Kartendaten, die Laufliste fragt bis zu 500 Einträge ab. Bei größeren Mengen oder versetzten Antworten können Werte auseinanderlaufen. Gesamtzahl und Ausschnitt gemeinsam liefern. Nach Unterbrechung des Ereignisstroms mit einem vollständigen Stand abgleichen.

### Ladezeit

Der aktuelle Build enthält rund 1,26 MB im Hauptskript, komprimiert etwa 362 kB. Die Routen werden vorab importiert. Selten genutzte Einstellungen und schwere Editoren bedarfsgerecht laden. Ladezeit und Zeit bis zur ersten bedienbaren Aktion auf einem durchschnittlichen Mobilgerät vergleichen.

### Überwachung und Updates

Die wichtigsten Signale sind Alter des ältesten wartenden Auftrags, letzte Runner-Meldung, Fehlerrate nach Ausführer, wiederholte Zustellungen und Alter der letzten Sicherung. Audit-Ereignisse geschützt extern archivieren. Bei Updates auch den Rückweg mit kompatiblem Runner testen.

### Wiederherstellung

Sicherungen aus dem Betriebsvolume kopieren. Tresorschlüssel getrennt sichern und Repositories sowie offene Worktrees berücksichtigen. Monatlich auf einer isolierten Instanz wiederherstellen und Anmeldung, Rechte, entschlüsselte Testverbindung und Testlauf prüfen. Datenverlust und Ausfallzeit messen.

**Nächster Nachweis**

Ein Ziel für den Pilotversuch wäre eine Übersicht in unter einer Sekunde bei 1.000 Karten in 95 von 100 Abrufen. Ein Wiederanlauftest muss außerdem zeigen, welche externen Aktionen schon erfolgt sind.

*packages/db/src/repositories/cards.ts · apps/web/src/app/pages.ts · docs/betrieb.md · Web-Build*

## 8. Wie genau entspricht die App dem Entwurf?

Für die sieben Hauptansichten wurden 282 sichtbare Bereiche in Chromium vermessen. Bei zwölf der vierzehn Aufnahmen stimmen Lage und Größe dieser Bereiche überein. Farbwerte einzelner Pixel weichen in allen Aufnahmen ab.

| Ansicht | RGB Desktop | RGB Mobil | Px Desktop | Px Mobil |
|---|---:|---:|---:|---:|
| Übersicht | 0,0080 % | 0,1498 % | 0,00 | 0,00 |
| Start vorbereiten | 0,0043 % | 0,1827 % | 0,00 | 0,00 |
| Ergebnis prüfen | 1,7693 % | 4,8068 % | 0,07 | 0,55 |
| Board | 0,0304 % | 0,0489 % | 0,00 | 0,00 |
| Integrationen | 0,0666 % | 0,0067 % | 0,00 | 0,00 |
| Posteingang | 0,0005 % | 0,0065 % | 0,00 | 0,00 |
| Agenten | 0,0045 % | 0,0073 % | 0,00 | 0,00 |

### So liest du die Tabelle

Die ersten beiden Messspalten zeigen den Anteil unterschiedlicher Bildpunkte. Schon eine Änderung um einen RGB-Wert zählt. Die letzten beiden zeigen den größten Abstand bei Position, Breite oder Höhe der geprüften Bereiche in CSS-Pixeln.

### Messbedingungen

Deutsches HTML und gebaute React-App mit denselben Beispieldaten, 1.440 und 390 CSS-Pixel breit, Pixeldichte 1,5. Für vollständige Bilder variiert die Höhe. Die Rohwerte sind in Messwerte.json gespeichert. Die Prüfung deckt die Hauptansichten ab. Andere Zustände, Dialoge und Browser sind separat abzunehmen.

### Größte Abweichung

Der Entwurf zeichnet das Höhenprofil direkt in HTML und SVG. Die Test-App erhält diese Beispielgrafik als gerendertes PNG. Beim Skalieren verschieben sich auch nachfolgende Texte. Weitere Unterschiede liegen unter anderem im Projektfilter und in der mobilen Navigation.

### Was im echten Projekt sichtbar ist

Die App liest .runlane/before.png und .runlane/after.png aus den Änderungen des geprüften GitHub-Commits. Die Bilder müssen mitgeliefert werden. Fehlt ein Bild, erklärt die Ansicht den Wechsel zum Code. Es wurde kein Kundencode zum Erstellen eines Bildes ausgeführt.

**Nächster Nachweis**

Eine pixelgenaue 1:1-Abnahme bleibt offen. Für den nächsten Vergleich einen unabhängigen PR mit zwei unterschiedlichen Bildern verwenden und Vorher, Nachher, Diff und Fehlerzustände zusätzlich vermessen.

*scripts/compare-workspace.mjs · Runlane.html · packages/providers/src/github.ts · docs/workspace.md*

## 9. In welcher Reihenfolge weiterarbeiten?

Meine Empfehlung ist ein durchgängiger Pilot mit einer messbaren Entscheidung pro Aufgabe. Die Reihenfolge orientiert sich am möglichen Schaden bei einem Fehler, danach am Nutzen für das erste Team.

### P0   Vor produktiven Schreibrechten

Produkt und Entwicklung legen die Bedingungen für Abnahme und Merge fest. Fehlende Checks, ein veränderter Commit und unklare Testergebnisse müssen eine eindeutige Entscheidung auslösen. Keine automatische Wiederholung einer ungeklärten externen Aktion.

### P0   Vor einem zweiten Team

Betrieb und Sicherheit prüfen projektgebundene Runner, Rechteentzug und den Rückweg nach einem Update. Mit einer getrennten Datenkopie die Wiederherstellung üben. Eine Person ohne Administratorrechte muss einen Wartegrund erkennen und die zuständige Person erreichen können.

### P1   Nächster Pilot

Den Assistenten umstellen, dann GitHub App und allgemeine Webhooks abschließen. Für einen gewählten Tracker genau einen vollständigen Ablauf dokumentieren. Eine weitere Integration erst nach einem erfolgreichen Endtest mit echten, freigegebenen Testkonten aufnehmen.

### P2   Ausbau nach Pilotdaten

Bei vielen manuellen Übergaben den passenden Chat-Kanal ergänzen. Bei vielen Fehlerkarten Sentry priorisieren. Bei Rechercheaufgaben zuerst versionierte Quellen einführen. Den Nutzen anhand von Zeit bis zur Entscheidung, Kosten pro abgenommener Änderung und Nacharbeit messen.

### Prüfbasis

693 automatisierte Tests bestanden, fünf blieben übersprungen. Alle 76 Browsertests bestanden. Web-Build, TypeScript für Web, Server und Browsertests, ESLint und Formatprüfung liefen lokal. Die Browserprüfung nutzt Chromium und synthetische Daten.

### Grenzen der Aussage

Diese Prüfung umfasste keinen neuen echten Agentenlauf, keinen Live-PR, keine externen Konten und keinen Docker-Wiederanlauf. Frühere Nachweise stehen im Alpha-Status. Unabhängiges Sicherheitsaudit, Nutzertest, Lasttest und produktive Freigabe bleiben offen.

**Nächster Nachweis**

Für die Pilotentscheidung den Anteil erfolgreich abgeschlossener Aufträge, doppelte externe Aktionen, die Zeit bis zur ersten Diagnose und Kosten inklusive Wiederholungen getrennt ausweisen.

*Erstanalyse S. 5 · docs/alpha-status.md · .github/workflows/ci.yml · e2e/ · lokaler Testlauf*
