# Google und Gmail

Das Gmail-Plugin (suchen, Entwurf anlegen, senden) braucht einen **eigenen** OAuth-Client bei Google. Mit einem echten Google-Konto ist der Ablauf noch nicht erprobt.

1. Unter [Einstellungen](/settings) → „Plugins“ das Gmail-Plugin prüfen und aktivieren.
2. Auf console.cloud.google.com ein Projekt anlegen und unter „APIs & Dienste → Bibliothek“ die **Gmail API** aktivieren.
3. Unter „Google Auth Platform“ den Zustimmungsbildschirm einrichten (Zielgruppe „Extern“) und unter „Datenzugriff“ die Rechte hinzufügen, die Runlane unter „Google“ anzeigt: `gmail.readonly`, `gmail.compose`, `gmail.send`.
4. Unter „Clients“ einen OAuth-Client vom Typ **„Webanwendung“** anlegen. Als „Autorisierte Weiterleitungs-URI“ genau die Adresse aus Runlane eintragen (Einstellungen → „Google“, endet auf `/api/google/callback`).
5. Client-ID und Client-Schlüssel in Runlane eintragen und „Verbinden“. Alle Rechte ankreuzen.

## Eine Mail schreiben lassen

Eine Karte vom Typ „Aktion“ anlegen, in „Werkzeuge“ z. B. `gmail.search, gmail.create_draft, gmail.send` eintragen und nach „Umsetzung“ schieben. Ein eigener Kartentyp „E-Mail“ ist noch nicht wählbar.

## Zu beachten

- Die Weiterleitungs-URL kommt aus `WERKBANK_PUBLIC_URL`. Google erlaubt `https` und `http://localhost`, aber keine IP-Adressen.
- Steht die App bei Google auf „Testen“, trage dein Konto als Testnutzer ein; die Anmeldung läuft dann nach 7 Tagen ab. „App veröffentlichen“ verhindert das, Google warnt dabei „Nicht überprüfte App“.
- Runlane speichert nur Client-Schlüssel und Refresh-Token, verschlüsselt.
- Gesendet werden nur reine Textmails ohne Anhänge. Vor dem Senden kommt die [Freigabe](/help/freigaben) mit Vorschau.

## Google Kalender

Aktiviere zusätzlich die **Google Calendar API**, füge `calendar.events` hinzu, aktiviere das Kalender-Plugin und verbinde Google unter [Einstellungen](/settings) erneut. Wähle auf der Aktionskarte die benötigten Werkzeuge. `google-calendar.list_events` listet Termine. `google-calendar.preview_event` zeigt Zeit, Zeitzone, Dauer, Teilnehmer und bei Schreibrecht Konflikte. `google-calendar.create_event` erstellt einen Einzeltermin nach [Einzelbestätigung](/help/freigaben). Google sendet Einladungen an die Teilnehmer.

Zum Verschieben und Löschen übernimm zuerst mit `google-calendar.read_event` die aktuelle Revision. `google-calendar.move_event` und `google-calendar.delete_event` verlangen diese Revision und eine Einzelbestätigung. Bei Serien und einzelnen Wiederholungen kannst du die Termindaten ansehen.

Zum Trennen des Kalenders in Runlane schaltest du nur das Kalender-Plugin unter Einstellungen aus. Gmail verwendet die bestehende Google-Verbindung weiter.
