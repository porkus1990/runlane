# Abgleich mit anderen Systemen (Sync)

[English](../en/sync/README.md) · API: [Sync-API](../api/sync.md)

Runlane kann Boards anderer Systeme in Projekte spiegeln, ohne dass es für jedes System eine eigene Schnittstelle gibt. Die Logik für Abgleich, Konflikte, Wiederholung, Rechte, Protokoll und Oberfläche gibt es genau einmal; ein **Konnektor** kennt nur sein System. Alle Beispiele in dieser Doku enthalten erfundene Daten.

## Überblick

| Begriff | Bedeutung |
|---|---|
| **Konnektor** | Adapter mit festem Vertrag ([Vertrag](vertrag.md)): liest Boards und Elemente eines Systems und schreibt optional zurück. Eingebaut: `git-issues` (Issues von GitHub, Gitea, GitLab) und `git-files` (Board-Dateien in einem Git-Repository). Weitere kommen als Plugin ([PLUGINS](../PLUGINS.md#sync-konnektoren)). |
| **Quelle** | Eine Anbindung je Instanz und System: Konnektor, Konfiguration, Zugangsverbindung, Zeitplan und das Verhalten bei neuen Boards (`propose` nur vorschlagen, Standard; `auto_create` Projekt und Link automatisch anlegen; `ignore`). Beliebig viele Quellen, nur der Besitzer legt sie an. |
| **Board** | Was eine Quelle liefert (Cockpit: eine Datei je Board; GitHub: ein Repository). Die Board-Erkennung findet neue Boards und merkt sich ihren Zustand (`proposed`, `linked`, `ignored`). |
| **Link** | Verbindet ein Board mit einem Projekt. Ein Projekt kann Links zu mehreren Boards aus mehreren Quellen haben; Karten tragen ihre Herkunft (`external_ref`). Leitung und Besitzer des Projekts legen Links an. |
| **Zuordnung** | Datenmenge am Link: Statuswert zu Spalte oder Rolle, externe Felder zu Kartenfeldern (Titel, Text, Priorität, Labels, Typ, freie Felder), Liste schreibbarer und geschützter Felder. **Profile** (z. B. `personal-cockpit`) sind nur gespeicherte Zuordnungen. |
| **Richtung** | `import`: nur lesen, nichts wird zurückgeschrieben. `two_way`: lokale Änderungen der erlaubten Felder gehen zurück an das System (nur mit Fähigkeit `push`). Ohne Angabe: `two_way`, wenn der Konnektor schreiben kann und die Zuordnung schreibbare Felder hat, sonst `import`. |
| **Konfliktregel** | `runlane_leads` (Standard): Die Karte gehört Runlane, Änderungen der Quelle werden zu Hinweisen, lokale Änderungen gewinnen auf dem Rückweg; `manual`: Konflikt wird gemerkt und in der Oberfläche aufgelöst; `external_wins`; `local_wins`; `latest_wins` (neuerer Zeitstempel, bei Gleichstand extern). |

### Regeln, die immer gelten

- **Nichts startet von selbst.** Abgeglichene Karten landen nie in Spalten, die Läufe starten (Auslöser); der Akteur `sync:<Link>` startet nie einen Lauf. Eine Zuordnung auf solche Spalten braucht die ausdrückliche Freigabe des Besitzers je Link (im Audit-Log). Texte aus fremden Systemen gelten als fremd (Prompt-Injection), Kommentare kommen als `system`-Kommentar.
- **Keine stille Überschreibung.** Der Abgleich arbeitet je Feld mit dem zuletzt abgeglichenen Wert beider Seiten: ändert nur eine Seite, wird übernommen; ändern beide, entscheidet die Konfliktregel. Unter `runlane_leads` übernimmt der Abgleich an vorhandenen Karten nichts von selbst ([Motor](motor.md#runlane-führt-runlane_leads-standard)). Der Server speichert dafür nur Hashes, nie Texte.
- **Kein Echo.** Was der Abgleich selbst schreibt, wird nicht zurückgespiegelt.
- **Löschen ist vorsichtig.** Extern gelöschte Elemente führen zu einem Hinweis (bei den anderen Regeln wird die Karte archiviert), nie wird gelöscht. Lokal archivierte Karten gehen nur mit Fähigkeit `delete` und `propagate_delete` an das System.
- **Geschützte Felder** werden nie geschrieben (Cockpit: `wer`).
- **Rechte:** Quellen (mit Zugangsdaten) nur Besitzer; Links Leitung und Besitzer; lesende Rollen sehen nur den Status. Die Zugangsverbindung muss für das Projekt freigegeben sein.
- **Betrieb:** Läufe sind Jobs mit Lease (kein Doppellauf, neustartsicher), Wiederholung mit Backoff, Kennzahlen, Diagnose-Hinweise, Audit ohne Inhalte.

## Schnelleinstieg: Cockpit-Boards verbinden

1. **Verbindung** (Einstellungen, Verbindungen): Typ GitHub, Gitea oder GitLab mit Zugriffstoken, nur Lesen reicht für `import`; für `two_way` Schreibzugriff auf Inhalte und Pull Requests.
2. **Quelle** (Einstellungen, „Quellen für den Abgleich“, „Quelle hinzufügen“): Konnektor `git-files`, Konfiguration
   ```json
   { "repository": { "provider": "github", "owner": "beispiel", "name": "cockpit" }, "preset": "personal-cockpit" }
   ```
   und die Verbindung aus Schritt 1. Ohne Zeitplan läuft nur auf Anforderung; ein Cron-Ausdruck mit fünf Feldern (z. B. `*/15 * * * *`) gleicht regelmäßig ab.
3. **Boards erkennen** („Jetzt erkennen“). Alle Dateien `board/projects/*.json` erscheinen in der Reihenfolge aus `board/overview.json`.
4. **Verbinden**: Boards auswählen, je Board „Als neues Projekt“ oder „Bestehendem Projekt zuordnen“, Profil `personal-cockpit`, Richtung `import`, Konfliktregel `runlane_leads`; „Ausgewählte verbinden“ legt alle in einer Anfrage an (alles oder nichts).
5. **Probelauf** im Projekt (Schaltfläche „Synchronisierung“) ansehen, dann „Jetzt abgleichen“. Ohne Probelauf bleibt der erste Lauf in der Oberfläche gesperrt.

Details, Zuordnungstabelle und Rückschreiben: [Cockpit](cockpit.md), Konnektor: [git-files](git-files.md). Mehrere Cockpits oder Repositories sind weitere Quellen.

## Schnelleinstieg: GitHub-Issues über den Motor

Der Issue-Abgleich läuft über den Motor; `RUNLANE_ISSUE_SYNC_ENGINE=0` hält den alten Dienst (veraltet) (siehe [Aktualisieren](../upgrade.md#issue-abgleich-auf-dem-sync-motor)): beim Start entstehen aus `issue_sync` und den verknüpften Repositories Quellen, Links und Elemente, ohne Karten doppelt anzulegen. Neue Verbindungen legt man danach wie jede andere Quelle an: Konnektor `git-issues`, Konfiguration `{ "provider": "github", "repositories": [{ "owner": "beispiel", "name": "app" }], "scope": "open" }`, Zugangsverbindung mit Token. Unterschiede zum alten Dienst: [git-issues](git-issues.md#umstellung-vom-alten-abgleich).

## Einzelseiten

| Seite | Inhalt |
|---|---|
| [Vertrag](vertrag.md) | Konnektor-Vertrag, Seiten und Cursor, Fehlerklassen, Konformitätstests |
| [Motor](motor.md) | Pull, Zuordnung, Push, Konflikte, Probelauf, Ausführung und Wiederholung |
| [Webhooks](webhooks.md) | Eingang `POST /api/v1/sync/hooks/:link`, Signatur, Wiederholungsschutz, Drosselung |
| [git-files](git-files.md) | Board-Dateien in einem Git-Repository lesen und per Pull Request zurückschreiben |
| [git-issues](git-issues.md) | Issues von GitHub, Gitea, GitLab, Umstellung vom alten Abgleich |
| [Cockpit](cockpit.md) | Personal Cockpit als Quelle, Zuordnung, Rückschreiben, alter Datei-Import |
| [Oberfläche](oberflaeche.md) | Einstellungen „Quellen“, Projekt „Synchronisierung“, Konflikte, Herkunft an Karten |

Betrieb: [Variablen und Kennzahlen](../betrieb.md#abgleich-mit-anderen-systemen), [Datenfluss](../datenfluss.md), [Aktualisieren](../upgrade.md), [Betriebs-Checkliste](../betriebs-checkliste.md).

## Grenzen

Der Vertrag kennt keinen Einzelabruf eines Elements: Konflikte auflösen und Werte lesen blättern über das ganze Board des Links (bei großen Boards langsam). `git-files` liest nur JSON, kein YAML. Das Konflikt-Abzeichen in der Projektübersicht fehlt (nur Board-Kachel und Projekt-Dialog). Der Rückverweis `runlane_card` im Cockpit wird vom Motor nicht von selbst gesetzt. Plugin-Konnektoren ohne Container haben technisch Netzzugang (die Host-Liste wird nur über den Abrufer des Servers durchgesetzt). Echtzeit-Abgleich über dauerhafte Verbindungen, Anhänge und der Abgleich zwischen zwei Runlane-Instanzen sind nicht Teil des Features.
