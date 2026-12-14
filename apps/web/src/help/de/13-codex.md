# Codex CLI und ChatGPT

Installiere Codex CLI auf dem Rechner des [Runners](/help/runner). Melde dich dort als derselbe Betriebssystembenutzer an, der den Runner startet:

```bash
codex login
codex login status
```

Wähle die Anmeldung mit ChatGPT. Ein erreichbarer Runner und eine aktive Anmeldung sind zwei getrennte Zustände. Unter [Agenten](/agents) siehst du die verfügbaren Ausführer, unter [Einstellungen](/settings) → „Verbindungen“ den geprüften Codex-Anmeldestatus des eingebauten Runners. Auf einem separaten Runner prüfst du den Status vor Ort.

Wähle auf einer Code-Karte `codex-cli` und einen passenden Runner. Der Agent läuft mit den Rechten dieses Benutzers. Das Docker-Serverimage enthält keine Codex CLI. Unter [System](/system) findest du Hinweise zu fehlenden Programmen und nicht erreichbaren Runnern.

## API-Abrechnung

Wenn OpenAI-API-Nutzung gewünscht ist, speichere einen Schlüssel unter „Verbindungen“. Die Option für API-Läufe hat Vorrang vor ChatGPT und kann Kosten auslösen. Ohne diese Option dient der gespeicherte Schlüssel zur Verbindungsprüfung. Ein Abonnement und API-Nutzung werden getrennt abgerechnet. Runlane kann Kosten nur auswerten, wenn der Ausführer sie meldet.
