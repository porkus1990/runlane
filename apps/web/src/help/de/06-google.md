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

Das Plugin „Google Kalender“ liest Termine und legt sie nach [Freigabe](/help/freigaben) an; ändern, löschen und Serien kann es nicht. Zusätzlich zu den Schritten oben: im Google-Projekt die **Google Calendar API** aktivieren, unter „Datenzugriff“ das Recht `calendar.events` hinzufügen, das Plugin aktivieren und unter [Einstellungen](/settings) → „Google“ **neu verbinden**. In der Karte die Werkzeuge `google-calendar.list_events, google-calendar.create_event` eintragen. Eingeladene Personen bekommen von Google eine Einladung.

Zum Deaktivieren schaltest du das Plugin unter Einstellungen aus und entfernst dort die Verbindung. Soll Google die Berechtigung ebenfalls entziehen, widerrufe sie im Google-Konto. Gmail-Sendungen und Kalendereinladungen erreichen die Empfänger tatsächlich.
