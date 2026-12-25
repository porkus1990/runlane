# Benachrichtigungen

Runlane meldet sich, wenn etwas auf dich wartet (Freigabe oder Rückfrage), fertig ist oder fehlschlägt. Die Nachricht nennt nur Kartenkennung und Titel.

## Deine eigenen Benachrichtigungen

Unter [Einstellungen](/settings) → „Konto“ → „Benachrichtigungen“ wählt jede Person selbst:

- **Nur meine Karten:** Karten, bei denen du zuständig bist, und, wenn niemand zuständig ist, Läufe, die du gestartet hast. So beginnen Mitglieder.
- **Alle meine Projekte:** jede Karte der Projekte, auf die du Zugriff hast. So beginnt der Besitzer.
- **Aus:** keine Push-Nachrichten.

Dazu wählst du die Ereignisse. Ohne eigene Wahl gelten die der Instanz. Zu Projekten ohne Zugriff kommt nichts, auch keine schon wartende Nachricht.

Eine Karte gibst du an der Karte unter „Zuständig“ an eine Person des Projekts. Das startet keinen Lauf: Ob und womit ein Agent arbeitet, bestimmen Agent und Modell der Karte. Mit dem Filter „Meine Karten“ siehst du nur deine.

- **Push:** auf dem Gerät „Auf diesem Gerät aktivieren“. Der Browser braucht dafür `https` (oder `localhost`); auf iPhone und iPad muss Runlane vorher zum Home-Bildschirm hinzugefügt werden. Jedes Gerät gehört zu dem Konto, das es zuletzt verbunden hat.

## Kanäle der Instanz

ntfy und E-Mail stellt der Besitzer unter [Einstellungen](/settings) → „Benachrichtigungen“ ein. Sie melden alle Karten an eine Adresse.

- **ntfy:** Server und Thema eintragen, bei Bedarf ein Zugriffstoken. Wer das Thema eines öffentlichen Servers kennt, liest mit.
- **E-Mail:** SMTP-Server, Absender und Empfänger. Ohne Verschlüsselung geht es nur zu einem Mailserver auf demselben Rechner.

„Testnachricht senden“ prüft alle eingerichteten Wege. Die Links in den Nachrichten kommen aus `RUNLANE_PUBLIC_URL`; soll das Handy sie öffnen, muss dort eine Adresse stehen, die es erreicht (z. B. über Tailscale).

Die Testnachricht löst echte Zustellungen aus. Zum Abschalten entferne deine Push-Geräte unter „Konto“ und deaktiviere die eingerichteten Kanäle. Offene Entscheidungen stehen weiterhin unter [Freigaben](/approvals).

## Sprache

Unter [Einstellungen](/settings) → „Benachrichtigungen“ wählt der Besitzer die „Sprache der Benachrichtigungen“ (Deutsch oder Englisch). Sie gilt für alle Nachrichten der Instanz.

Die Oberfläche folgt deiner eigenen Sprache, auch bei den Meldungen von Runlane an Karten und im Protokoll eines Laufs. Texte von Personen und Agenten bleiben, wie sie geschrieben wurden; ältere Meldungen und die eines älteren Runners bleiben deutsch. Ein neues Projekt bekommt seine Spaltennamen in der Sprache der Person, die es anlegt; bestehende Spalten werden nicht umbenannt.
