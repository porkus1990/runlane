# Benachrichtigungen

Runlane meldet sich, wenn etwas auf dich wartet (Freigabe oder Rückfrage), fertig ist oder fehlschlägt. Einstellbar unter [Einstellungen](/settings) → „Benachrichtigungen“. Die Nachricht nennt nur Kartenkennung und Titel.

- **Push:** auf dem Gerät „Auf diesem Gerät aktivieren“. Der Browser braucht dafür `https` (oder `localhost`); auf iPhone und iPad muss Runlane vorher zum Home-Bildschirm hinzugefügt werden.
- **ntfy:** Server und Thema eintragen, bei Bedarf ein Zugriffstoken. Wer das Thema eines öffentlichen Servers kennt, liest mit.
- **E-Mail:** SMTP-Server, Absender und Empfänger. Ohne Verschlüsselung geht es nur zu einem Mailserver auf demselben Rechner.

„Testnachricht senden“ prüft alle eingerichteten Wege. Die Links in den Nachrichten kommen aus `WERKBANK_PUBLIC_URL`; soll das Handy sie öffnen, muss dort eine Adresse stehen, die es erreicht (z. B. über Tailscale).

Die Testnachricht löst echte Zustellungen aus. Zum Abschalten entferne die Push-Geräte und deaktiviere die eingerichteten Kanäle. Offene Entscheidungen stehen weiterhin unter [Freigaben](/approvals).
