# Sync: Oberfläche (Quellen, Verknüpfungen, Zuordnung)

Stand: Pakete SY-10a und SY-10b. API: [docs/api/sync.md](../api/sync.md). Englisch: [ui.md](../en/sync/ui.md).

## Einstellungen, Abschnitt „Quellen für den Abgleich“ (nur Besitzer)

Der Abschnitt erscheint nur, wenn `/api/auth/me` den Besitzer meldet; der Server erzwingt das zusätzlich.

- **Liste der Quellen**: Name, Konnektor, Zustand (Aktiv, Pausiert, Fehler), letzter und nächster Lauf, Fehlercode des letzten Laufs, Zahl erkannter und verknüpfter Boards.
- **Quelle hinzufügen**: Name, Konnektor, Konfiguration, Zugangsverbindung (aus den Verbindungen der Instanz), Zeitplan (Cron mit 5 Feldern, leer = nur auf Anforderung) und das Verhalten bei neuen Boards (Vorschlagen, Automatisch als Projekt anlegen, Ignorieren). Das Konfigurationsformular wird aus dem JSON Schema des Konnektors erzeugt (`GET /api/sync/connectors`): Text, Zahl (ganze Zahl, Grenzen), Ja/Nein, Auswahl, Liste von Texten (eine pro Zeile) und verschachtelte Objekte; Pflichtfelder und Beschreibungen kommen aus dem Schema, alles Unbekannte wird zu einem JSON-Feld. Der Server prüft die Konfiguration erneut.
- **Bearbeiten, Pausieren, Löschen**: Löschen fragt nach und entfernt die Quelle mit Boards, Verknüpfungen, Läufen und Konflikten; angelegte Karten bleiben.
- **Jetzt erkennen**: startet die Board-Erkennung; die Liste der Boards aktualisiert sich einige Sekunden lang selbst.

### Erkannte Boards verbinden

„Boards anzeigen“ listet die erkannten Boards mit Zustand (Vorgeschlagen, Verknüpft, Ignoriert). Mehrere Boards lassen sich auswählen. Je ausgewähltem Board:

| Einstellung | Standard |
|---|---|
| Ziel: **Als neues Projekt** (Name mit dem Board-Namen vorbelegt) oder **Bestehendem Projekt zuordnen** | neues Projekt |
| Profil (nur wenn der Konnektor gespeicherte Profile anbietet) | ohne Profil |
| Richtung: Nur importieren oder In beide Richtungen | Nur importieren |
| Konfliktregel | Manuell auflösen |

„Ausgewählte verbinden“ sendet alle Boards in einer Anfrage (alles oder nichts) und zeigt das Ergebnis je Board. „Ignorieren“ blendet vorgeschlagene Boards aus. Danach im Projekt den Probelauf ansehen, bevor der erste Abgleich läuft.

## Projekt, Schaltfläche „Synchronisierung“

Projektleitung und Besitzer sehen die Schaltfläche immer; andere Mitglieder nur, wenn das Projekt Verknüpfungen hat, und dann nur lesend (Rechte aus dem Server, fail-closed). Je Verknüpfung (auch aus mehreren Quellen) stehen da: Quelle, Board, Richtung, Konfliktregel, Zustand, letzter und nächster Lauf, Fehlercode, offene Konflikte.

- **Zuordnung bearbeiten**: Statusfeld, Statuswert → Spalte (Rolle oder konkrete Spalte des Projekts), externes Feld → Kartenfeld (Titel, Text, Priorität, Labels, Typ oder freies Feld), Liste der schreibbaren und der geschützten Felder (geschützt hat Vorrang). Lokale Prüfung (leere oder doppelte Namen, Obergrenzen) vor dem Speichern.
- **Spalten mit Auslöser**: Der Schalter „Spalten mit Auslöser erlauben“ ist nur für den Besitzer bedienbar, warnt und fragt vor dem Freigeben nach; die Freigabe steht im Audit-Log. Zielt ein Statuswert auf eine solche Spalte, weist die Oberfläche darauf hin.
- **Probelauf**: zeigt eine Tabelle der geplanten Änderungen (Art, Titel, Felder), ohne zu schreiben. „Jetzt abgleichen“ bleibt gesperrt, bis ein Probelauf gesehen wurde (gilt für Verknüpfungen ohne bisherigen Lauf und nach einer geänderten Zuordnung).
- **Pausieren/Fortsetzen**, **Verknüpfung löschen** (mit Bestätigung; die Karten bleiben).

Neue Verknüpfungen legt man in den Einstellungen unter „Quellen für den Abgleich“ an.

## Status, Konflikte und Herkunft (SY-10b)

**Status je Verknüpfung.** Im Dialog „Synchronisierung“ zeigt jede Verknüpfung ein Abzeichen „Zustand: Aktiv/Pausiert/Fehler“ (Text, nicht nur Farbe), „N offene Konflikte“, den letzten und nächsten Lauf, den letzten Fehler als übersetzten Text (feste Fehlerklassen, nie der Rohtext des Servers) und die letzten fünf Läufe: Art (Abruf, Zurückschreiben, Boards erkennen), Zustand, Start, Dauer und Zähler (angelegt, geändert, archiviert, Konflikte, zurückgeschrieben). Die Anzeige aktualisiert sich über das Server-Ereignis `sync.link` (siehe [Sync-API](../api/sync.md#live-ereignis)), nicht nach Zeit. Die Schaltfläche „Synchronisierung“ im Projekt trägt das Abzeichen „N offene Konflikte“.

**Konfliktliste (Leitung und Besitzer).** Unter den Verknüpfungen stehen die offenen Konflikte, nach Karte gruppiert. Je Konflikt das Feld und die Gegenüberstellung „Bei uns“ und „Extern“. Der Server speichert nur Hashes (E-40); beide Werte werden beim Öffnen frisch gelesen (`GET …/sync-conflicts/:conflict/values`, auf 2000 Zeichen gekürzt) und nur als Text angezeigt, nie als HTML. Ist das externe System gerade nicht lesbar oder das Element weg, steht ein Hinweis statt des Werts; Auflösen bleibt möglich. „Unsere Version übernehmen“ und „Externe Version übernehmen“ fragen vorher nach; danach bestätigt eine Meldung das Ergebnis und die Liste aktualisiert sich. Andere Mitglieder sehen weder Liste noch Werte (Rechte aus dem Server, fail-closed).

**Herkunft an Karten.** Karten, die der Abgleich angelegt hat (`external_ref.provider = sync`), zeigen im Kartenpanel „aus <Quelle> · <Board>“ (Namen aus den Verknüpfungen des Projekts, ersatzweise der Konnektorname) und, falls das Original eine Adresse hat, den Link „Original öffnen“. Verlinkt werden nur `http` und `https` (`target="_blank"`, `rel="noopener noreferrer"`); andere Adressen werden nicht verlinkt. Die Kachel auf dem Board zeigt „aus <Quelle>“ und, für Leitung und Besitzer, das Abzeichen „Konflikt“ bei offenem Konflikt.

## Test-Konnektor für Browser-Tests

Mit `RUNLANE_E2E_FAKE_SYNC=1` registriert der Server den In-Memory-Konnektor `fake` mit drei erfundenen Boards und dem Profil `standard` (`apps/server/src/modules/sync-e2e-fake.ts`). Nur `playwright.config.ts` setzt die Variable; im Betrieb bleibt sie ungesetzt und das Modul tut nichts. Zusätzlich gibt es nur dann die Testhilfe `POST /api/test/sync-fake/change` (Besitzer; ändert ein Element des Fake-Systems von außen, um einen Konflikt zu erzeugen); ohne die Variable ist die Route nicht registriert und nicht Teil des OpenAPI-Vertrags. Specs: `e2e/sync-sources.spec.ts`, `e2e/sync-conflicts.spec.ts`.
