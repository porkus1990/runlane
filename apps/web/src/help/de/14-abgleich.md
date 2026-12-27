# Abgleich mit anderen Systemen

Runlane holt Boards anderer Systeme in Projekte: Issues von GitHub, Gitea und GitLab oder Board-Dateien in einem Git-Repository. Weitere Systeme kommen als Plugin. Noch nicht mit echten Konten geprüft.

## Einrichten

1. Unter [Einstellungen](/settings) eine Verbindung mit Zugriffstoken speichern. Nur Lesen reicht für den Import.
2. Unter „Quellen für den Abgleich“ eine Quelle anlegen. Das darf nur der Besitzer. Ein Zeitplan (Cron, z. B. `*/15 * * * *`) gleicht regelmäßig ab, ohne ihn läuft nur auf Anforderung.
3. „Jetzt erkennen“, Boards anzeigen und mit einem neuen oder vorhandenen Projekt verbinden.
4. Im Projekt unter „Synchronisierung“ den Probelauf ansehen und dann abgleichen. Voreingestellt ist „Runlane führt“.

## Wer führt

Runlane ist das führende Board, die Quellen liefern zu. Titel, Text, Status, Priorität, Labels und Art einer Karte ändert, verschiebt oder archiviert keine Quelle von selbst.

- **Sofort:** Neue Einträge der Quelle werden als Karte angelegt.
- **Hinweise:** Ändert die Quelle etwas an einer vorhandenen Karte, steht an der Karte „Neues aus …“. Du siehst beide Werte, geänderte Stellen sind markiert, und du wählst je Feld „Übernehmen“ oder „Lassen“. Ein Hinweis blockiert nichts, und Übernehmen startet nie einen Lauf.
- **Beide Seiten geändert:** Was du selbst geändert hast, ist nicht vorgewählt. Titel, Text, Labels, Priorität und Art werden erst nach deiner Entscheidung gesendet; „Lassen“ sendet dann deinen Wert. Beim Status gewinnt Runlane sofort.
- **Zusatzfelder:** Eigene Felder und Herkunftsangaben der Quelle werden ohne Hinweis still aktualisiert, solange du sie nicht selbst geändert hast.
- **Gelöscht:** Verschwindet der Eintrag in der Quelle, bleibt die Karte. Du kannst sie archivieren oder behalten.
- **Gelöschtes bleibt weg:** Was du in Runlane archivierst, kommt nicht wieder, auch nicht nach dem Trennen und erneuten Verknüpfen desselben Boards.
- **Rückweg:** „Hereinholen und Erledigtes zurückmelden“ schreibt deine Änderungen an erlaubten Feldern in die Quelle, „Nur hereinholen“ schreibt nichts. Voreingestellt ist der Rückweg, wenn die Quelle schreiben kann und das Profil schreibbare Felder hat.
- **Nicht gemeldet:** Kommt eine Änderung nicht in der Quelle an, steht an der Karte, warum, zum Beispiel weil die Quelle die Spalte nicht kennt, ein Pull Request noch geprüft wird, der Eintrag dort nicht mehr existiert oder die Verknüpfung nur hereinholt. Im letzten Fall hilft „Rückmeldung einschalten“ unter „Synchronisierung“.

Es startet nichts von selbst. Pro Verknüpfung kannst du statt „Runlane führt“ eine ältere Konfliktregel wählen; dann folgt die Karte den Änderungen der Quelle, und auch dort gelöschte Einträge archivieren die Karte.

## Wenn der Abgleich stillsteht

War eine Quelle mit Zeitplan seit mindestens zwei Intervallen und einer Stunde nicht erfolgreich, zeigen Übersicht und [System](/system) dem Besitzer Name, letzten Erfolg und Grund. Der Hinweis verschwindet nach dem nächsten Erfolg.
