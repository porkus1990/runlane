# Runlane – Umsetzungsplan

Ausgangsstand `3110d25` · [Gesamtanalyse](gesamtanalyse.md) · [Arbeitsbereich](workspace.md) · [Unternehmensbetrieb](enterprise-plan.md)

**Zwischenstand `ef38db4`** · Die sieben Hauptansichten bestehen den Bildvergleich bei beiden Breiten. In den Paketen 01–08 sind Änderungen umgesetzt und lokal geprüft. Der [Abnahmebericht](abnahme-p0.md) trennt die Nachweise von den offenen Punkten. Die Häkchen beziehen sich auf das gesamte Abnahmekriterium eines Pakets.

Die Kontrollkästchen stehen für die noch ausstehende Abnahme. Für jeden Abschluss das Testprotokoll und den Commit beim Paket ergänzen. Die Rollen bezeichnen die vorgeschlagene Zuständigkeit. Die Zielwerte sind Vorschläge für den Pilotversuch.

## 1. Erster Schritt zur 1:1-Abnahme

**P0   /   Oberfläche und Ausführung**

Die sieben Hauptansichten sind im Stand 3110d25 umgesetzt. Alle 14 Aufnahmen zeigen noch Pixelunterschiede. Zuerst klären wir den größten Unterschied in der mobilen PR-Ansicht. Parallel lassen sich Start und Wiederanlauf absichern.

- [ ] **01 · Alle Entwürfe als Testfälle erfassen**

  Frontend und Design · Sofort

  HTML und PDF versionieren. Je Ansicht, Dialog und Zustand die Referenz, Beispieldaten, Schrift, Browser und Fenstergröße festhalten. Mit der PR-Prüfung bei 390 Pixeln beginnen. Dort weichen aktuell 4,8068 % der Bildpunkte ab.

  **Abnahmekriterium**

  Für jede Vorlage gibt es ein Bildpaar und ein Differenzbild. Der Test erkennt bereits einen abweichenden Pixel. Für interaktive Zustände gilt das HTML. Abweichungen zur PDF-Vorlage bleiben bis zur Klärung offen.

- [ ] **02 · Layout und Bildvorschau korrigieren**

  Frontend · Nach 01

  Bildskalierung und Textposition in der PR-Prüfung korrigieren, dann Projektfilter, Symbole und mobile Navigation. Für funktionale Tests einen unabhängigen PR mit zwei unterschiedlichen Bildern sowie einen ohne Bilder verwenden.

  **Abnahmekriterium**

  Bei identischen Eingaben weichen in keinem Referenzfall Pixel ab. Vorher, Nachher und Diff zeigen die richtigen Inhalte. Fehlende Bilder führen mit Hinweis zur Codeansicht.

- [ ] **03 · Start und Wartegrund vereinheitlichen**

  Server und Frontend · Sofort

  Manuellen Start und Verschieben über dieselbe Prüfung führen. Auf der Karte, im Posteingang und auf der Übersicht fehlende Angaben, Offline-Status, Belegung, Pause und Budget verständlich unterscheiden.

  **Abnahmekriterium**

  Nach Neuladen bleibt derselbe Grund sichtbar. Nach paralleler Korrektur startet genau ein Lauf. Bei Übernahme verschwindet der Wartegrund.

- [ ] **04 · Wiederholung nach Fehlern absichern**

  Server und Runner · Parallel zu 03

  Versuche verknüpfen. Vor externen Aktionen eine stabile Vorgangs-ID speichern. Nach Verbindungsabbruch das Ergebnis abgleichen. Bei unbekanntem Ergebnis eine Entscheidung anfordern.

  **Abnahmekriterium**

  Ein Abbruch nach einer externen Aktion erzeugt keine zweite Wirkung. Fehler und Zeitüberschreitung bleiben auch bei eigenen Spalten sichtbar, bis der Folgeversuch gelingt.

**Für die visuelle Freigabe zählen alle Referenzfälle. Der Vergleich verwendet inzwischen keine Pixeltoleranz mehr. Start, Wartezeit und Wiederholung decken die ersten drei Tests der Erstanalyse ab.**

*Erstanalyse 01–03  /  Gesamtanalyse 2, 5 und 8  /  scripts/compare-workspace.mjs*

## 2. Wann darf Runlane schreiben?

**P0   /   Freigaben, Sicherheit und Betrieb**

Diese vier Arbeiten können während der visuellen Korrekturen beginnen. Für die ersten Versuche verwenden wir Testdaten. Vor produktiven Schreibrechten müssen die folgenden Nachweise vorliegen.

- [ ] **05 · Abnahme an den geprüften Commit binden**

  Server und Produkt · Parallel zu 01

  Tests, Bilder und Akzeptanzkriterien demselben Commit zuordnen. Pro Projekt regeln, ob fehlende CI die Abnahme verhindert. Für den Pilotbetrieb schlage ich vor, fehlende Pflichtprüfungen zu blockieren.

  **Abnahmekriterium**

  Bei neuem Commit oder Zielbranch verfällt die bisherige Prüfung. Offene und fehlgeschlagene Pflichtprüfungen blockieren. Abnahme und Merge bleiben getrennt protokolliert.

- [ ] **06 · Rollen und Runner trennen**

  Sicherheit und Betrieb · Sofort

  Zwei Projekte mit getrennten Konten und projektgebundenen Runnern einrichten. Die Rechte für Rückfragen, externe Freigaben, Abnahme und Merge durchspielen. Für kritische Aktionen eine zweite Person vorsehen.

  **Abnahmekriterium**

  Fremde Karten, Logs und Ereignisse bleiben verborgen. Entzug beendet betroffene Zugriffe. Ein ungeeigneter Runner erhält weder Auftrag noch Zugangsdaten.

- [ ] **07 · Zugänge und externe Daten prüfen**

  Server und Sicherheit · Sofort

  Prüfergebnisse an die aktuelle Version des Zugangs binden. Im Katalog Rechte, Prüfzeit und nutzbare Aktionen ausweisen. Ziel und Inhalt vor dem Versand anzeigen. Umfang und Löschfristen für Protokolle definieren.

  **Abnahmekriterium**

  Eine verspätete Antwort kann keinen ersetzten Zugang freigeben. Ein Widerruf stoppt den nächsten Abruf. In Protokollen, Fehlermeldungen und Exporten erscheinen keine Schlüssel.

- [ ] **08 · Wiederherstellung und Rückweg erproben**

  Betrieb · Nach 04 und 06 abschließen

  Sicherung und Schlüssel getrennt verwalten. Auf einer leeren Instanz Daten, Anhänge, Repositories, offene Arbeiten und Testzugänge wiederherstellen. Update und Rückkehr zur vorherigen Version mit passendem Snapshot üben.

  **Abnahmekriterium**

  Ausfallzeit und Datenverlust sind gemessen. Anmeldung, Rechte, Testlauf und Abgleich externer Aktionen funktionieren. Alarme melden verlorene Runner, Budget und überfällige Sicherungen.

**Bei unzulässigem Zugriff, Datenverlust oder doppelter externer Aktion den Pilotversuch stoppen. Neue Läufe pausieren, laufende Aufträge prüfen und externe Wirkungen vor dem Neustart abgleichen.**

*Erstanalyse 04–05  /  Gesamtanalyse 5–7  /  docs/enterprise-plan.md und docs/betrieb.md*

## 3. Vom ersten Projekt zum Pull Request

**P1   /   Einrichtung und Konnektoren**

Für den ersten Pilotversuch nehme ich ein kleines Team mit GitHub und einem separaten Runner an. Bei Linear, Jira, Sentry, n8n, Drive und Notion ist bisher die Zugangsprüfung umgesetzt. Die folgenden Arbeitsabläufe stehen noch aus.

- [ ] **09 · Einrichtung und Entscheidungen vereinfachen**

  Frontend und Produkt · Nach 03 und 06

  Im Assistenten erst Projekt und Repository, dann Runner und Testlauf anbieten. Einstellungen in fünf durchsuchbare Bereiche gliedern. Im Posteingang rollenbezogene Aktionen und passende Antwortvorschläge zeigen.

  **Abnahmekriterium**

  Die Hauptaktion ist bei 1.180 × 757 sichtbar. Rückfrage und Prüfung funktionieren bei 390 Pixeln, per Tastatur, mit Bildschirmleser und bei 200 % Zoom. Bestehende Referenzen erneut vergleichen.

- [ ] **10 · GitHub App mit Repository-Auswahl anbinden**

  Integrationen · Nach 05–07

  Installation, Rechteanzeige und Entzug für einzelne Repositories umsetzen. Vom ausgewählten Issue über die Karte und den Lauf bis zum PR mit CI und Rückmeldung testen.

  **Abnahmekriterium**

  Ein erlaubtes Repository funktioniert vollständig. Ein gesperrtes bleibt unzugänglich. Der Entzug während des Ablaufs verhindert die nächste Aktion und zeigt einen verständlichen Grund.

- [ ] **11 · Webhooks und n8n zuverlässig zustellen**

  Integrationen und Server · Nach 04 und 07

  Signierte Ereignisse für Rückfragen, Fehler und Prüfungen mit stabiler ID, Zustellprotokoll und begrenzten Wiederholungen an n8n senden. Eingehende Ereignisse zunächst als Entwürfe speichern.

  **Abnahmekriterium**

  Doppelte Zustellung erzeugt genau eine Karte und keinen Lauf. Eine ungültige Signatur wird abgewiesen. Ein ausgefallener Empfänger kann die Zustellung sicher nachholen.

- [ ] **12 · Linear oder Jira durchgängig verbinden**

  Integrationen und Produkt · Nach 10 und 11

  Zuerst den Tracker des Pilotteams umsetzen. Ticket und Karte dauerhaft verknüpfen, PR und Ergebnis zurückmelden und festlegen, welches System den Status führt. Für den Piloten genügt der erste Tracker. Danach folgt der zweite.

  **Abnahmekriterium**

  Ein Ticket erzeugt genau eine Verknüpfung. Wiederholung, parallele Änderungen und Rechteentzug führen weder zu Duplikaten noch zu still überschriebenen Änderungen.

**Den ersten vollständigen Durchlauf mit einem freigegebenen Testkonto protokollieren. Für jeden Dienst den geprüften Funktionsumfang und die offenen Grenzen im Alpha-Status festhalten.**

*Erstanalyse 04 und 06  /  Gesamtanalyse 3–4  /  docs/alpha-status.md und docs/workspace.md*

## 4. Wie wir über die Freigabe entscheiden

**Pilot und Ausbau   /   P1–P2**

Vor dem Pilotversuch stehen die Messungen aus Paket 13. Paket 14 prüft den vollständigen Ablauf. Die Reihenfolge für den weiteren Ausbau in 15 und 16 richtet sich danach, wo das Pilotteam am meisten Zeit verliert.

- [ ] **13 · Last, Kosten und Aktualität messen**

  Entwicklung und Betrieb · Ab 03 parallel

  Mit 100, 1.000 und 10.000 Karten Abrufzeit, Datenmenge und Wartezeiten messen. Gesamtzahl und Laufliste auch oberhalb von 500 Einträgen abgleichen. Bei Bedarf Abfragen aufteilen, Routen später laden und Ereignisse nachholen.

  **Abnahmekriterium**

  Nach Wiederverbindung stimmen Anzahl und Status. Vorgeschlagenes Ziel bei 1.000 Karten ist eine Übersicht unter einer Sekunde bei 95 von 100 Abrufen. Fehlende Kosten bleiben als unbekannt sichtbar.

- [ ] **14 · Pilot und Freigabe dokumentieren**

  Produkt, Test und Betrieb · Nach 01–13 im Pilotumfang

  Mit fünf neuen Personen, einem Testprojekt und einem echten Agentenlauf alle sechs Fälle der Erstanalyse prüfen. Build, Typen, Lint, automatisierte Tests, Docker-Upgrade und Rückweg dokumentieren. Übersprungene Tests einzeln bewerten.

  **Abnahmekriterium**

  Mindestens vier von fünf starten ohne Hilfe. Alle fünf erkennen die Blockade binnen zehn Sekunden. Keine doppelte externe Aktion. Abnahmequote, Kosten und Nacharbeit je Änderung liegen vor.

- [ ] **15 · Fehler und Kommunikation anbinden**

  Integrationen · Je nach Pilotbedarf nach 14

  Sentry-Gruppen mit bereinigter Meldung, Version und PR verbinden. Für Slack oder Teams Rückfragen im ursprünglichen Thread verlinken. Freigaben bleiben in der angemeldeten Runlane-Ansicht.

  **Abnahmekriterium**

  Eine Fehlergruppe führt zu einer Karte. Wiederauftreten nach einem Release aktualisiert diese Karte. Der Chat-Link zeigt nur berechtigten Personen den Vorgang.

- [ ] **16 · Wissen und weitere Anbieter ausbauen**

  Integrationen und Sicherheit · Je nach Pilotbedarf nach 14

  Für Drive, Docs und Notion einzelne Quellen mit Version und erneuter Rechteprüfung anbieten. OAuth-Erneuerung testen. Gmail, Kalender und weitere Git-Anbieter mit Testkonten prüfen. Confluence, Graph und Azure DevOps nach Bedarf ergänzen.

  **Abnahmekriterium**

  Jede Quelle hat einen Versionsbezug. Nach Entzug kann der Agent sie nicht erneut lesen. Nur einzeln nachgewiesene Anbieter und Aktionen erhalten den Status „einsatzbereit“.

**Ein Paket gilt mit verlinktem Testprotokoll, Commit und dokumentierten Restpunkten als abgenommen. Kalendertermine hängen von Teamkapazität und Zugang zu den Testsystemen ab.**

*Erstanalyse 01–06  /  Gesamtanalyse 7 und 9  /  docs/enterprise-plan.md für den weiteren Betrieb*
