# Automatik und Zustände

Ist die [Auftragsautomatik](/help/start) eines Projekts an oder hast du für eine Karte „Umsetzen lassen“ gewählt, hat die Karte genau **einen Zustand**. Er steht auf der Kachel, in der Karte, unter „Braucht dich“ und bei den Agenten gleich. In der Karte ist unten ein Knopf hervorgehoben: Das ist der nächste Schritt.

## Die Zustände

| Zustand | Was los ist | Dein Hauptknopf |
| --- | --- | --- |
| Läuft | Ein Agent arbeitet. | Lauf ansehen |
| Wartet auf freien Platz | Es geht von selbst los. | – |
| Wartet aufs Limit | Das Nutzungslimit ist erreicht. Danach geht es von selbst weiter. | – |
| Pausiert, Geplant, Wartet auf eine Karte | Absichtlich angehalten. | – |
| Wird geprüft | Prüfung und Checks laufen. | – |
| Bereit zum Mergen | Fertig, nur der Merge fehlt. | Mergen |
| Frage an dich, Freigabe nötig | Der Agent wartet auf dich. | Antworten oder Entscheiden |
| Du bist dran | Nur ein Mensch kommt weiter. Der Satz nennt, was fehlt. | Erledigt |
| Erledigt | Nichts mehr zu tun. | – |

„Braucht dich“ zählen nur „Bereit zum Mergen“, „Frage an dich“, „Freigabe nötig“ und „Du bist dran“.

## Was die Automatik selbst tut

- Sie startet Karten, sobald Platz ist. Angefangene Arbeit geht vor neuen Karten.
- Sie bessert nach, wenn die Prüfung schwere Befunde hat, Tests oder Checks rot sind oder es Konflikte gibt, höchstens zweimal.
- Sie macht weiter nach einem Nutzungslimit, einem Neustart oder einem abgebrochenen Lauf.
- Sie beantwortet eine Rückfrage einmal selbst („entscheide selbst“), bevor sie dich fragt.

## Selbst mergen

Mit der Projektregel „Selbst mergen, sobald die Tests des Agenten grün sind“ mergt Runlane und schließt die Karte. Ohne geprüftes Ergebnis oder ohne Tests mergt Runlane nie selbst: Dann steht die Karte auf „Bereit zum Mergen“.

## Wann sie anhält

Sie hält an, wenn ein Mensch nötig ist: Konto, Geld, Recht, Gerät, Löschen, Wirkung nach außen, oder dein Merge. Nach zehn automatischen Läufen ohne dein Zutun hält sie ebenfalls an.

## Was die Knöpfe bewirken

- **Erledigt:** Der Auftrag ist fertig, die Karte geht nach „Erledigt“. Läuft noch ein Agent oder ist der Pull Request offen, fragt Runlane vorher. Ein offener Pull Request bleibt offen. Dasselbe gilt, wenn du die Karte nach „Erledigt“ ziehst.
- **Agent weitermachen lassen:** Ein weiterer Lauf auf demselben Branch. Du kannst etwas dazuschreiben. Das bestätigt, dass du geprüft hast, was die Befehle früherer Läufe nach außen getan haben können.
- **Antworten, Entscheiden:** Der Lauf geht mit deiner Antwort weiter.
- **Agent entscheiden lassen:** Der Agent wählt selbst.
- **Mergen:** Prüft Ziel und Checks und fragt einmal nach.
- **Stoppen, Abbrechen:** Die Karte steht dann auf „Du bist dran“.
- **Ausgeführt, Nicht ausgeführt:** Bei einer unklaren Aktion nach außen, zum Beispiel einer E-Mail: Du sagst, was wirklich passiert ist.

Ziehst du eine Karte nach „Bereit“ oder „Umsetzung“, arbeitet der Agent weiter. Ziehst du sie nach „Wartet auf dich“ oder „Ideen“, ist sie zurückgestellt. „Review“ ändert nur die Ansicht.
