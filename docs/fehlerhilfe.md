# Fehlerhilfe

[English](en/troubleshooting.md) · [Betrieb](betrieb.md)

| Symptom | Prüfung | Handlung | Sollzustand |
|---|---|---|---|
| Agent-CLI fehlt im Container | Ausführer unter System und Agenten prüfen | CLI als Benutzer eines separaten Runners anmelden und Runner anbinden | Der Runner meldet den Ausführer |
| Git-Zugriff scheitert | Verbindung, Rechte und Test-Repository prüfen | Token-Rechte oder Projektverknüpfung korrigieren | „Prüfen“ bestätigt Zugriff auf das gewünschte Repo |
| Modell nicht verfügbar | Ausführer, Modellwahl und Konto beim Anbieter prüfen | Berechtigtes Modell und passenden Ausführer wählen | Der nächste Lauf zeigt das gewählte Modell |
| Runner offline | Dienst, ausgehenden Zugriff und Server-Adresse prüfen | Adresse oder Token korrigieren und Dienst neu starten | Agenten zeigt „Online“ und einen aktuellen Kontakt |
| Tagesbudget verbraucht | Gemeldete Kosten unter „Automatik und Limits“ prüfen | Bis zum nächsten Budgettag warten oder Limit anpassen | Ein eingereihter Lauf kann bei freiem Runner starten |
| Freigabe abgelaufen | Status in der Karte oder unter Freigaben prüfen | Erneut prüfen und die angebotene Fortsetzung verwenden | Der Folgelauf erscheint in der Karte |
| PR-Checks fehlen | PR-Status und Leserechte beim Anbieter prüfen | Rechte ergänzen und den PR-Status erneut aktualisieren | Vorhandene Checks sind im Review sichtbar |
| Restore unvollständig | Sicherungsordner, Master-Key und Dateirechte prüfen | Server stoppen und passende Sicherung mit zugehörigem Schlüssel zurückspielen | Anmeldung, Projekte und bekannte Verbindungen funktionieren |

Der Systembericht lässt sich lokal prüfen und herunterladen. Bereinige ihn vor einer Weitergabe.
