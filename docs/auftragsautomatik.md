# Arbeiten ohne manuelle Kartenbewegungen

**Einmal beauftragen, dann den Fortschritt im Board sehen.** Die Projektautomatik läuft im Server des normalen Arbeitsbereichs. Sie merkt sich, welche Aufgabe bis zu welchem Ziel ausgeführt werden darf. Das Schließen des Browsers unterbricht einen Auftrag nicht. Ist der einzige Server oder passende Runner auf einem ausgeschalteten PC, kann dieser keine Arbeit ausführen.

Als **Besitzer** öffnest du das Projektboard und klickst neben dem Projektnamen auf **Auftragsautomatik**. Wähle **Automatisch**, prüfe die Übernahme aus „Bereit“, Ziel, Agent und Budget. Scrolle im Dialog bis **Auswirkungen prüfen** und bestätige erst nach der Vorschau mit **Regel bestätigen und speichern**.

Die Bildschirmfotos zeigen ein Testprojekt im regulären Arbeitsbereich.

| Ansicht | Projektboard | Auftragsautomatik |
| --- | --- | --- |
| Desktop | [Schaltfläche neben dem Projektnamen](media/workspace/de/automatic-board-1440.png) | [Dialog und Ziel](media/workspace/de/automatic-settings-1440.png) |
| Smartphone | [Schaltfläche oben im Board](media/workspace/de/automatic-board-390.png) | [Dialog und Übernahme](media/workspace/de/automatic-settings-390.png) |

## Das ganze Projekt abarbeiten

In den Stufen **Bis zum Pull Request** und **Automatisch** arbeitet Runlane alle offenen Karten des Projekts ab, eine nach der anderen: erst „Bereit“, dann Ideen, dann wartende und blockierte Karten, jeweils wichtige zuerst und unabhängig vom Typ. Niemand muss Karten verschieben oder einzeln starten. Die Option **Alle offenen Karten von selbst abarbeiten** ist standardmäßig aktiv. Wer nur einzelne Aufträge vergeben möchte, entfernt vor dem Speichern das Häkchen.

Jede Karte kommt einmal an die Reihe. Nochmals läuft sie, wenn ein Mensch sie danach wieder nach „Bereit“ legt. Stellt der Agent bei einer Aktion fest, dass sie Codeänderungen braucht, stellt Runlane sie auf „Code“ um und startet sie erneut. Folgekarten eines Agenten nimmt Runlane ebenfalls, deren eigene Folgekarten aber nicht mehr. Issues aus fremden Quellen muss ein Mensch einmal verschieben. Karten mit Termin oder Planbindung folgen ihrem Termin oder Plan. Ein leeres Budget setzt keine Grenze. Für einen Test ohne kostenpflichtige Läufe ausdrücklich `0` eingeben.

## In fünf Minuten ausprobieren

1. Als Besitzer im regulären Projektboard neben dem Projektnamen **Auftragsautomatik** öffnen. Unter **Automatik für dieses Projekt** zunächst **Beobachten** wählen. Derselbe Bereich ist über die Projekteinstellungen erreichbar. Über **Auswirkungen prüfen** die Vorschau ansehen und bestätigen. Die Vorschau zählt Karten, aktive Aufträge und bereitstehende Neuvergaben. Beobachten beauftragt keine Karte.
2. Eine neue Recherche als Idee speichern. In der Karte **Ablauf prüfen** wählen. Das Ticket zeigt die Entscheidung ohne Auftrag an einen Runner. Der Beobachter startet auch nach einem Moduswechsel keine beobachteten Karten von selbst.
3. Für das erste freigegebene Projekt **Bis zum Pull Request** wählen. Agent, Zielbranch, gegebenenfalls Repository, Ablaufdatum und Gesamtbudget festlegen. Ein leeres Budget setzt keine Kostengrenze. Mit 0 startet kein kostenpflichtiger Lauf. Für lokale Tests nur den isolierten Testausführer verwenden. Eine Code-Aufgabe braucht ein eindeutiges Repository.
4. Eine zweite Aufgabe anlegen und die erste als Vorgänger wählen. Im zweiten Ticket **Umsetzen lassen** wählen. Ohne Freigabe der ersten Karte bleibt die zweite vorgemerkt. Den ersten Auftrag erteilen. Nach erfüllter Abhängigkeit vergibt Runlane die Folgearbeit. Bei zwei Code-Aufträgen muss eine Vorarbeit mit PR integriert sein. Ein lokales Ja ersetzt diesen Nachweis nicht.
5. In **Braucht dich** echte Fragen und Freigaben bearbeiten. Für Wartezeit, Auftragshistorie, Teilaufgaben und Kosten das Ticket öffnen. Ein explizit gewählter Agent bleibt gebunden. Ist Claude Code ausgewählt und nur Codex verfügbar, wartet der Auftrag. Die Projektvorgabe greift bei fehlender Kartenwahl.

## Claude Code und Codex im selben Projekt

Wähle in der Auftragsautomatik einen der beiden CLI-Agenten und aktiviere bei Bedarf **beide Anbieter erlauben**. Das Standardverhalten belässt den Auftrag beim vorgegebenen Agenten. Die zusätzliche Freigabe gilt für den ersten Lauf eines neuen, direkt beauftragten Code-Tickets ohne Agentenbindung, mit automatischer Modellwahl und vertrauenswürdigem Ausführungsprofil. Bei festen Modellen, zusätzlicher Planung, Einzelfreigabe jedes Schritts, Reviews und Planaufgaben bleibt die automatische Anbieterwahl aus.

Vor der Vergabe berücksichtigt Runlane nur zugeordnete, verfügbare Runner mit passenden Ausführungsrechten, Datenklassen und Fähigkeiten. Für den Preisvergleich werden jeweils 1.000 Eingabe- und 1.000 Ausgabeeinheiten zum hinterlegten Modellpreis angesetzt. Das ist eine Vergleichsgröße. Der tatsächliche Verbrauch hängt vom Auftrag ab. Bei gleichen oder beidseitig unbekannten Preisen zählt die Warteschlange pro freiem Platz im Projekt. Die Voreinstellung entscheidet bei Gleichstand. Ein bereits gestarteter Lauf wechselt den Anbieter bei einer Rückfrage nicht.

## Welche Auslöser zählen?

| Auslöser | Auswirkung |
| --- | --- |
| Offene Karte | Bei eingeschalteter Automatik erteilt Runlane den Auftrag im Namen des Besitzers, unabhängig von Spalte und Typ. Eine Aktion braucht dabei keinen Plan zur Freigabe; Aufrufe mit Außenwirkung legt Runlane einzeln vor. |
| Karte bei ausgeschalteter Automatik | Idee, Import, Beschriftung, Synchronisation oder Sammeländerung erteilen keinen Auftrag. Die bestehenden separaten Auslöser für reguläre Einzelbewegungen und Zeitpläne bleiben erhalten. |
| Bestätigter Auftrag | Der Server speichert Auftrag, Regelstand, Umfang und Vorgangsschlüssel. Neue Vergaben prüfen diese Bindung erneut. Eine fehlende Beschreibung kann der beauftragende Besitzer nachreichen. |
| Einmaliger Termin | Bei expliziter Übernahme durch den Auftrag wechselt der Zeitpunkt vom bisherigen Zeitplan zum Auftrag. Beim Widerruf entfällt auch der Termin. Eine verspätete Ausführung hängt von der Nachholregel ab. |
| Serie | Eine wiederkehrende Vorlage separat mit `start_series` freigeben. Pro fälligem Termin entstehen eine Karte und ein Auftrag. Bei Überschneidungen gilt die Terminregel. Der Widerruf entfernt die künftigen Termine. Bereits beauftragte Einzelkarten lassen sich separat widerrufen. |
| Klick, API oder Spaltenwechsel bei bestehendem Auftrag | Derselbe Auftrag behält Termin, Agent und Budget. Wiederholungen erteilen keine weitere Vergabe. |
| Freigegebener Plan | **Plan umsetzen lassen** beauftragt genau die gestartete Revision. Abhängigkeiten, parallele Schreibpfade, Kosten, Fähigkeiten und Übergaben werden für jeden Schritt geprüft. |
| Folgekarte eines Agenten | Nur explizite Pflichtteile derselben Arbeit mit gültigem Erstellungsbeleg sind zulässig. Keine externe Aktion, keine freie Weiterdelegation. Unabhängige Hinweise bleiben Ideen. |
| Freigegebene Sentry-Regression | Eine beobachtete Gruppe kann für eine ausdrücklich gebundene Version genau einen Folgeauftrag erzeugen. [Quellen und die Grenzen aller 38 Anbindungen](automation-sources.md) |
| Agent stellt eine Frage | Bei einer sicheren, bestätigten Konvention kann eine Fortsetzung entstehen. Wahlmöglichkeiten, Berechtigungen, Zahlungen und Freigaben bleiben persönliche Entscheidungen. |

### Konventionen

Im Projektwissen einen manuellen, projektweit sichtbaren und verbindlichen Eintrag vom Typ Coding anlegen und als Besitzer bestätigen. Der Titel und der Wert müssen exakt passen.

| Titel | Zulässige Werte |
| --- | --- |
| FAQ: Welchen Paketmanager verwendet das Projekt? | npm, pnpm, yarn, bun |
| FAQ: Welche Einrückung verwendet das Projekt? | 2 Leerzeichen, 4 Leerzeichen, Tabs |
| FAQ: Which package manager does this project use? | npm, pnpm, yarn, bun |
| FAQ: Which indentation does this project use? | 2 spaces, 4 spaces, Tabs |

Weitere unterstützte Titel und Werte stehen im [Verzeichnis der Konventionen](../apps/server/src/automation/conventions.ts). Dazu zählen Zeilenenden, Node-Version, Testframework und Zeichenkodierung.

Das gilt für offene Fragen ohne Auswahloptionen nach dem Ende eines Agentendurchgangs. Version, Gültigkeit und Eindeutigkeit werden nochmals geprüft. Eine wiederholte Frage pro Karte und Gesamtauftrag hält an. Planaufgaben und interaktive Terminals bleiben ausgenommen.

## Freigaben, Geld und Abschlüsse

- **Aus** ist der Anfangszustand. In **Automatisch** kann das Ziel zusätzlich ein bestätigter Merge oder eine geprüfte Auslieferung sein. [Qualitätsprüfungen, Release-Dienst und Rollback](automation-quality.md) beschreiben die nötigen Nachweise. Die GitHub-REST-Anbindung kann den Zielstand beim Merge nicht atomar absichern. Dort ist ein manueller Merge erforderlich. Runlane kann das Ergebnis danach abgleichen.
- Ein separater, ausdrücklich aktivierter Schalter lässt die Übergabe eines bereits gemergten Entwicklerschritts durch den Server zu. Voraussetzungen sind bestätigte CI-Prüfungen im Format `[ci:build]`, übereinstimmende Tests, vollständige Dateiliste innerhalb beider Freigaben, unabhängige Codeprüfung, endgültige Abrechnung und keine zusätzlichen Pflichtartefakte oder persönlichen Prüfpflichten. Die Übergabe enthält den Regelstand, Commit, Pfade und einen Prüfnachweis. Widerrufene Übergaben werden nicht automatisch ersetzt.
- Für Planungs- und Testschritte kann der Besitzer die automatische Übergabe eines exakt vorgegebenen Ergebnisses erlauben. Die freigegebene Revision enthält einen Artefaktpfad, das Prüfkriterium `[sha256:<Hexwert>]` und den Prüfbefehl `runlane:sha256`. Runlane prüft den vollständigen Ergebnistext lokal. Ein abweichender Inhalt, ein anderer Eingabestand oder eine Pflicht zur persönlichen Prüfung verhindern die Übergabe.
- Eine zusätzliche Agentenprüfung benötigt einen für Lesezugriff geeigneten Ausführer. Die Kartenwahl für den Prüfer hat Vorrang. Ohne Auswahl versucht Runlane denselben Ausführer. Eine codefreie Zusammenfassung ersetzt keine Prüfung des Diffs.
- Ohne eingetragenes Budget gibt es keine Kostengrenze, auch nicht je Lauf (Ausnahme: das Agent SDK wird immer nach Verbrauch abgerechnet und hält ohne eigene Angabe bei 5 USD je Lauf). Ist ein Budget eingetragen, gilt es gemeinsam für Hauptlauf, gebundene Teile, Reviews, Folgeversuche und Planschritte. Eine ungeklärte Abrechnung sperrt dann weitere bezahlte Vergaben. Das normale Limit verwendet gemeldete Kosten und begrenzt eine Rechnung beim Anbieter nicht garantiert. Das strikte Profil blockiert einen Anbieter ohne technisch durchsetzbare Grenze.
- **Pausieren** verhindert neue Vergaben. Ein aktiver Lauf kann separat abgebrochen werden. **Auftrag widerrufen** entzieht die Befugnis und entfernt noch wartende Vergaben. Die Freigabe gilt für den gespeicherten Umfang. Geänderte Aufträge und abgelaufene Regeln erfordern eine erneute Entscheidung. Die Wiederholung eines Befehls verwendet denselben Vorgangsschlüssel. [HTTP-Schnittstelle](api/automation.md)

## Betrieb und Wiederanlauf

Für dauerhafte Ausführung den [Server mit persistentem Datenverzeichnis](betrieb.md) und einen [getrennten Runner](team-upgrade.md) auf eingeschalteten Systemen betreiben. Eine aktive schreibende Serverinstanz und HTTPS am Zugang verwenden. Ein Runner arbeitet für alle Projekte; ihn auf ein Projekt zu beschränken ist möglich, aber nicht nötig. Kein Runner erhält das Serverdatenverzeichnis oder den Docker-Socket. Claude Code und Codex einzeln auf Anmeldung, benötigte Werkzeuge, Speicher und Projektzugriff prüfen.

Vor dem Update die Instanz pausieren, laufende Arbeiten auslaufen lassen, Sicherung und getrennten Tresorschlüssel prüfen. Das additive Schema 0014 legt die Regeln, Aufträge und Vorgänge an. Beim Start prüft der Server fällige Aufträge und verarbeitet danach bis zu 40 je Takt. Ein fehlender Browser, ein ausgefallener Runner und ein unterbrochener Netzwerkaufruf sind unterschiedliche Fälle. Bei unklarer externer Wirkung erst den tatsächlichen Zielzustand ermitteln.

Nach jeder Wiederherstellung ist der Serverstart bis zum [dokumentierten Abgleich](betrieb.md#abgleich-nach-dem-zurückspielen) gesperrt. Bei aktivierten Projektregeln pausiert Runlane die Instanz und diese Regeln. Die früheren Freigaben verlieren ihre Gültigkeit. Bis zum Abgleich **die wiederhergestellte Umgebung vom Netz trennen** und externe Zustelldienste ausgeschaltet lassen. Eigenständige Synchronisationen und ältere Integrationen haben eigene Schalter. Neuere PRs, Zustellungen, Releases und Abrechnungen am Ziel abgleichen. Erst danach die benötigten Aufträge neu freigeben. Bei zu wenig Speicher keine Schreibvorgänge erzwingen. Speicher bereitstellen, Datenbank und Sicherung prüfen und kontrolliert wieder starten. Für den Rückweg das [passende Paar aus Programm und Sicherung](upgrade.md) verwenden.

Die geschützte Route `/metrics` enthält aggregierte Auftragszahlen, manuelle Bewegungen, überfällige Prüfungen, gemeldete Kosten, Reservierungen und die älteste Wartezeit je Grund. Keine Tickettexte oder persönlichen Kennungen werden als Labels ausgegeben. Die Zeitwerte messen den aktuellen Zustand. Die Historie zählt Abschlüsse anhand der aufbewahrten Ereignisse. Eine persönliche Freigabe, Antwort, Abnahme, Unterbrechung, Verschiebung oder Bearbeitung innerhalb des Auftrags verhindert die Einstufung als unbeaufsichtigt. Die [Alarmregeln](../deploy/enterprise/alerts.yml) melden unter anderem fehlende Folgetermine sowie Wartezeiten auf Budget oder Runner.

[Lokaler Prüfstand und offene Arbeiten](abnahme-automatik.md)
