# Erste Schritte

Runlane ist ein Board, dessen Karten KI-Agents umsetzen. Ein **Projekt** ist ein Board, eine **Karte** eine Aufgabe, ein **Lauf** ein Versuch eines Agents, sie zu erledigen. Ausgeführt werden Läufe von einem **Runner**: dem, der im Server steckt, oder einem auf deinem eigenen Rechner.

## In vier Schritten zum ersten Lauf

Der [Einrichtungsassistent](/welcome) führt durch dieselben Schritte; jeder lässt sich überspringen.

1. **Besitzer:** Beim ersten Start legst du über den Einrichtungs-Link aus dem Server-Log dein Konto an.
2. **Verbindung:** Unter [Einstellungen](/settings) ein Token deines Git-Anbieters speichern und mit „Prüfen“ testen ([GitHub, Gitea und GitLab](/help/github)).
3. **Runner:** Prüfen, dass ein Runner `claude` kann ([Runner](/help/runner), [Claude](/help/claude)).
4. **Projekt:** Ein Projekt mit Repository anlegen oder vorhandene [importieren](/help/import).

## Übersicht und Suche

„Braucht dich“ bündelt Rückfragen, offene Freigaben, Fehler, blockierte Starts und fertige Prüfungen. Ein Klick auf die Überschrift der Übersicht blendet die Prüfungen aus, ein zweiter zeigt sie wieder. Karten, die nur in einer Warte-Spalte liegen (zum Beispiel nach einem Import), stehen darunter zugeklappt unter „Wartet“ und zählen nicht. Steht ein [Abgleich](/help/abgleich) still, weist die Übersicht den Besitzer darauf hin. „Neue Aufgabe“ legt eine Karte im ausgewählten Projekt an, ohne einen Lauf zu starten.

Öffne die globale Suche mit **Strg + K** oder **⌘ + K**. Der Stern merkt sich bevorzugte Projekte in diesem Browser. Die Suche findet Projekte sowie Karten anhand von Nummer, Titel, Beschreibung, Akzeptanzkriterien und Kommentaren. Mit den Pfeiltasten wählst du einen Treffer, **Enter** öffnet ihn.

## Agenten und Verlauf

Unter [Agenten](/agents) zeigt „Aktiv“ die laufenden und wartenden Läufe, „Verlauf“ die früheren. Beides sehen auch Mitglieder, für ihre Projekte. „Runner“ mit Modellen und Limits sieht nur der Besitzer. Der Anmeldestatus von Claude Code und Codex bezieht sich auf den eingebauten Runner. Eine Modellliste gibt die Konfiguration wieder. Der Anbieter entscheidet, welche Modelle dein Konto nutzen kann.

Die Suche im Verlauf berücksichtigt gespeicherte Nachrichten und Ergebnisberichte. Ein Klick öffnet das zugehörige Protokoll. Kosten und Tokenzahlen werden nur erfasst, soweit der Ausführer sie meldet. Bei Abo-Modellen können Kostendaten fehlen.

**Unterbrechen** stoppt einen laufenden Prozess und schiebt die Karte nach „Wartet auf dich“, sofern die Spalte existiert. Mit „Mit Anweisung fortsetzen“ beginnt ein weiterer Lauf. Ob die frühere Sitzung weiterverwendet werden kann, hängt von der gespeicherten Sitzung und dem Runner ab. Bereits ausgeführte Aktionen bleiben bestehen.

Unter einem arbeitenden Lauf gibt es das Feld **Hinweis an den Agenten**. Die Rollen Entwickler und Leitung sowie der Besitzer können damit nachsteuern:

- **Danach berücksichtigen:** Der Agent arbeitet zu Ende. Danach startet ein Folgelauf mit allen wartenden Hinweisen in ihrer Reihenfolge, noch vor automatischer Nacharbeit und Prüfung.
- **Jetzt umsteuern:** Der Lauf wird unterbrochen und sofort mit dem Hinweis fortgesetzt. Ein begonnener Schritt kann halb fertig sein; der Agent wird darauf hingewiesen. Ein unterbrochener Befehl kann bei echten Agenten schon gewirkt haben, zum Beispiel durch einen Push. Steuert der Besitzer angemeldet um, bestätigt er das mit dem Klick: Die Fortsetzung startet, sobald der Runner das Ende des Laufs bestätigt hat. Bei allen anderen, auch bei API-Tokens, wartet sie, bis der Besitzer in der Aufgabe geprüft hat; die Aufgabe steht dann unter „Braucht dich“. Bestätigt der Runner das Ende nicht oder ist noch eine andere externe Aktion offen, muss der Besitzer immer selbst prüfen.

Wartende Hinweise stehen darunter und lassen sich zurückziehen. Wird der Lauf abgebrochen, schlägt er fehl oder ist die Nutzungsgrenze erreicht, starten sie nichts; sie gehen mit, wenn du weitermachst. Folgeläufe zählen für das Tageslimit und das Budget. Reicht es nicht, bleibt der Hinweis mit dem Grund stehen.

## Aufgaben planen

„In Teilaufgaben zerlegen“ übernimmt offene Listenpunkte aus der Beschreibung und den Akzeptanzkriterien. Ohne Liste schlägt die Runlane drei Arbeitsschritte vor. Bearbeite die Zeilen vor dem Anlegen. Auf Wunsch wartet jede neue Karte auf die vorherige. Die ursprüngliche Karte bleibt erhalten.

Ein Agentenprofil ergänzt den Auftrag um Hinweise zur Arbeitsweise. Die Berechtigungen bleiben unverändert. Bei Code-Karten kannst du einen zusätzlichen Prüfbericht aktivieren. Dann erstellt die Runlane nach einem erfolgreichen Lauf eine Recherche-Karte. Der ausgewählte Ausführer erhält die Aufgabe und den Ergebnisbericht. Dieser Lauf kann Kosten verursachen.

## Eine Karte ausführen

Öffne eine Karte und wähle **Lauf starten** oder **In Warteschlange stellen**. Die Karte kann in ihrer Spalte bleiben. Beim direkten Einzelstart müssen die nötigen Angaben vollständig und die Vorgänger erledigt sein.

Unter **Projekt-Einstellungen → Auftragsautomatik** kann der Besitzer einen Auftrag über mehrere Schritte zulassen. **Idee speichern** erstellt einen Entwurf. Mit **Umsetzen lassen** merkt sich Runlane den Auftrag und prüft selbst, wann er starten kann. Bei **Beobachten** siehst du die Empfehlung ohne Ausführung. Im Ticket stehen der Grund für eine Wartezeit und die nächste Prüfung.

Ein Import, ein Abgleich oder eine Sammeländerung erteilt keinen Auftrag. Das gilt auch für Spalten mit Auslöser. Eine freigegebene Quelle braucht ihre eigene Regel.

Ein neues Projekt hat die Spalten „Ideen“, „Bereit“, „Umsetzung“, „Wartet auf dich“, „Review“ und „Erledigt“. Schiebst du eine Karte nach **„Umsetzung“**, startet ein Lauf. Dafür braucht die Karte einen Titel und eine Beschreibung, eine Code-Karte außerdem ein Repository im Projekt. Fehlt etwas, bleibt sie dort liegen und bekommt einen Kommentar, was fehlt. Wartet sie auf eine andere Karte („Abhängigkeiten“), startet sie erst, wenn diese in „Erledigt“ liegt.

Bei einem Code-Lauf arbeitet der Agent in einem eigenen Git-Worktree auf einem eigenen Branch. Danach führt der Runner den Testbefehl des Projekts aus (falls einer hinterlegt ist), pusht den Branch und öffnet einen Pull Request. Die Karte geht nach „Review“, nach dem Merge nach „Erledigt“. Standardmäßig bestätigst du den Merge selbst. Eine automatische Zusammenführung setzt eine ausdrückliche Freigabe für das Projekt, den Zielbranch und den Auftrag voraus. Fehlen Nachweise oder ist eine Entscheidung nötig, hält Runlane an.

Am einfachsten geht es über **„Änderungen prüfen“** in der Karte: Dort mergt **„Abnehmen und mergen“** den Pull Request und schließt die Karte, nach einer Rückfrage. Hat GitHub die Checks gar nicht gestartet (Zahlung, Ausgabenlimit), genügen die grünen Tests des Agenten für genau diesen Commit.

Als Besitzer kannst du offene GitHub-PRs auch in der Karte unter „Läufe“ zusammenführen. Klicke neben „PR-Status aktualisieren“ auf **„Mergen“**, prüfe Zielbranch, Commit und Checks und wähle die Merge-Methode. Erst **„Jetzt mergen“** löst den Merge aus. Bei laufenden oder fehlgeschlagenen Checks kannst du erneut prüfen. Sind keine Checks sichtbar, kann auch die Leseberechtigung fehlen.

Unter **Änderungen prüfen** siehst du die von GitHub gelieferten Dateivergleiche. GitHub kann große Änderungen kürzen. „Auf GitHub kommentieren“ veröffentlicht einen allgemeinen PR-Kommentar.

Was ein Lauf geändert hat, zeigt **Änderungen** am Lauf und in der Karte unter „Läufe“, auch bei lokalen Repositories. Ein Klick auf eine Zeile öffnet ein Kommentarfeld; **Nachbessern** schickt alle Hinweise in einen Folgelauf. Bei einem lokalen Repository stehen dort auch der Branch und der Befehl zum Zusammenführen. Sehr große Änderungen erscheinen ohne Inhalt der betroffenen Dateien.

Welche Spalte Läufe startet, stellst du in den Einstellungen der Spalte am Board ein.

## Bilder und Dateien

Unter **Anhänge** in der Karte fügst du Dateien hinzu: mit dem Knopf (am Handy Kamera oder Galerie), durch Hineinziehen oder indem du ein Bild aus der Zwischenablage einfügst. Erlaubt sind PNG, JPEG, WebP, GIF, PDF, TXT, MD, CSV, JSON und LOG, höchstens 10 MB je Datei und 20 je Karte. Anhängen und löschen darf, wer die Karte bearbeiten darf; lesen, wer das Projekt sieht.

Beim nächsten Lauf mit Repository liegen die Dateien für den Agenten im Ordner `.runlane-attachments` seines Arbeitsordners. Der Ordner wird nach dem Lauf entfernt und kommt nicht in Commits. Karten ohne Repository (Aktion, Recherche) bekommen die Dateien nicht. Ein eigener Runner muss dafür aktuell sein.

## Repository und Befehle

Am Board unter „Einstellungen“ verknüpfst du Repositories und trägst Einrichtungs- und Testbefehl ein. Beides geht nur mit deiner Anmeldung, nicht mit einem API-Token: Die Befehle laufen auf dem Runner mit dessen Rechten.

## Projekt verwalten

Am Board unter „Einstellungen“ ändert der Besitzer Name, Beschreibung und die Regeln für Agenten; das Kürzel bleibt fest. Ganz unten lässt sich das Projekt archivieren oder löschen. Ein archiviertes Projekt startet keine Läufe und steht auf der Übersicht unter „Archivierte Projekte“, von dort holst du es zurück. Löschen verlangt das Kürzel und entfernt Karten, Läufe und Protokolle endgültig; dein Repository bleibt bestehen.

## Was die Oberfläche noch nicht kann

- Ein lokales Repository ohne Anbieter bekommt keinen Pull Request: Das Ergebnis ist ein Branch, die Karte bleibt in „Review“.

Der Weg von der Karte über Branch und Pull Request bis zum Merge ist mit echtem Claude Code und einem echten GitHub-Repository erprobt. Andere Git-Dienste sind bisher nur mit Testdaten geprüft.

## Demo, Codex und Diagnose

Öffne die [Demo](/demo), um die Oberfläche mit Beispieldaten auszuprobieren. Für einen echten Code-Lauf kannst du einen angemeldeten [Codex-Runner](/help/codex) verwenden. Beispielkarte: „Lokale Einrichtung in der README erklären“. Als Akzeptanzkriterium beschreibst du, welche Befehle und Voraussetzungen der Abschnitt nennen soll. Prüfe nach dem Lauf den Diff und die Checks, bevor du den Pull Request mergst oder den lokalen Branch selbst übernimmst.

Startet die Karte nicht, prüfe unter [System](/system) die Hinweise und unter [Agenten](/agents) Runner, Ausführer, Warteschlange und Limits. Eine gespeicherte Kostenangabe von null und fehlende Kostendaten sind verschiedene Befunde.

## Ungespeicherte Eingaben

Klappt das Speichern nicht, bleibt der Text im Feld mit dem Hinweis „Noch nicht gespeichert“. Speichere ihn erneut oder verwirf ihn. Kommentare bleiben je Karte erhalten, bis sie angekommen sind, solange der Browser-Tab offen ist.

## Gleichzeitige Änderungen

Hat ein anderer Mensch, ein Agent oder der Abgleich dasselbe Feld geändert, während du es bearbeitet hast, siehst du beide Fassungen und wählst eine oder führst sie zusammen. Änderungen an anderen Feldern gehen ohne Rückfrage durch.

## Darstellung

Unter **Einstellungen → Darstellung und Sprache** (auch im Menü „Mein Arbeitsbereich“) wählst du das Farbschema: **System** folgt dem Gerät, **Hell** und **Dunkel** bleiben fest. Die Wahl gilt für diesen Browser.

## Archiv

Eine Karte archivierst du in der Karte unter „Weitere Optionen“; „Rückgängig“ in der Meldung holt sie sofort zurück. Später findest du sie im Projektboard unter **Filter → Archivierte anzeigen** oder über die globale Suche unter „Archiv“. „Wiederherstellen“ legt sie ans Ende ihrer bisherigen Spalte und startet keinen Lauf. Wiederherstellen kann, wer Karten bearbeiten darf.

## Fälligkeit

Das Datum setzt du in der Karte bei den Auftragsdetails unter „Fällig“. Die Kachel zeigt „Fällig 28.12.“; ab dem Tag danach steht dort rot „Überfällig 28.12.“ (maßgeblich ist die Zeitzone deines Browsers). Am Projektboard filterst du unter **Filter → Fälligkeit** nach „Überfällig“ oder „Diese Woche“ (heute bis Sonntag). Die Übersicht listet Überfälliges getrennt von „Braucht dich“. Erledigte und archivierte Karten zählen nicht.

## Mehrere Karten auf einmal

Am Projektboard schaltet **Auswählen** Kästchen auf den Kacheln ein (Maus, Finger oder Leertaste; Escape beendet). Unten verschiebst du die gewählten Karten, setzt die Priorität, fügst ein Label hinzu, entfernst eines oder archivierst sie; nach dem Archivieren holt „Rückgängig“ sie zurück. Geändert wird nur, was gewählt **und** zu sehen ist, höchstens 200 Karten; die Zahl steht im Knopf. Karten mit laufendem oder wartendem Lauf werden beim Archivieren übersprungen und genannt.

Eine Sammelaktion startet nie einen Lauf, auch nicht beim Verschieben in eine Spalte, die sonst Läufe startet. Dafür verschiebst oder startest du jede Karte einzeln. Ein beim Wiederherstellen schon verstrichener einmaliger Termin wird entfernt.

## Lange Titel

Kacheln zeigen höchstens drei Zeilen, der volle Titel steht in der Karte. Beim Import kannst du den vorgeschlagenen kürzeren Titel ändern; das Original steht in der Beschreibung.

## Boards und Karten

Ein Projekt öffnet direkt sein Board. „Alle Projekte“ zeigt jede Karte nach Zustand: suchen, nach Projekt filtern und per Ziehen oder über das Kartenmenü innerhalb ihres Projekts verschieben. Eine Karte sieht in der Seitenansicht und als eigene Seite gleich aus. Am Handy wählst du einen der vier Zustände als Reiter; eine Karte lässt sich auch auf einen Reiter ziehen. Je Zustand erscheinen zuerst 50 Karten.

Nach Läufen zeigt die Karte Prüfbefunde und je Akzeptanzkriterium „Erfüllt“, „Nicht erfüllt“ oder „Unklar“ mit Nachweis; abgehakt wird nichts automatisch. „Kriterien vorschlagen“ startet einen Lauf, dessen Vorschlag du selbst übernimmst.

## Ohne Netz

Fällt die Verbindung weg, steht das sofort oben, mit der Zahl der wartenden Änderungen. Sie werden gesendet, sobald du wieder online bist, solange der Tab offen bleibt. Beim Schließen oder Neuladen fragt der Browser vorher nach, manche Handy-Browser tun das nicht.

Ein abgeschickter Kommentar, den der Server noch nicht bestätigt hat, bleibt auch nach dem Schließen erhalten: Er steht wieder im Feld der Karte mit dem Hinweis „Noch nicht gesendet“. Gesendet wird er erst, wenn du auf „Senden“ drückst. Er ist nur für dein Konto in diesem Browser sichtbar und wird beim Abmelden, beim Leeren des Feldes oder nach sieben Tagen gelöscht. Andere wartende Änderungen gehen beim Schließen verloren.
