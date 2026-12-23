# Abgleich mit anderen Systemen

Runlane spiegelt Boards anderer Systeme in Projekte: Issues von GitHub, Gitea und GitLab oder Board-Dateien in einem Git-Repository. Weitere Systeme kommen als Plugin. Noch nicht mit echten Konten geprüft.

## Einrichten

1. Unter [Einstellungen](/settings) eine Verbindung mit Zugriffstoken speichern. Nur Lesen reicht für den Import.
2. Unter „Quellen für den Abgleich“ eine Quelle anlegen. Das darf nur der Besitzer. Ein Zeitplan (Cron, z. B. `*/15 * * * *`) gleicht regelmäßig ab, ohne ihn läuft nur auf Anforderung.
3. „Jetzt erkennen“, Boards anzeigen und mit einem neuen oder vorhandenen Projekt verbinden.
4. Im Projekt unter „Synchronisierung“ den Probelauf ansehen und dann abgleichen.

## Was gilt

- **Nur importieren** ist der Standard. „In beide Richtungen“ schreibt erlaubte Felder zurück.
- Es startet nichts von selbst, und nichts wird still überschrieben: Ändern beide Seiten dasselbe Feld, steht es in der Konfliktliste.
- Extern gelöschte Elemente archivieren die Karte, sie wird nicht gelöscht.

## Wenn der Abgleich stillsteht

War eine Quelle mit Zeitplan seit mindestens zwei Intervallen und einer Stunde nicht erfolgreich, zeigen Übersicht und [System](/system) dem Besitzer Name, letzten Erfolg und Grund. Der Hinweis verschwindet nach dem nächsten Erfolg.
