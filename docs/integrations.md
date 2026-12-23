# GitHub App und Webhooks

Welche Dienste im Verzeichnis als „geprüft“ oder „experimentell“ gelten, steht in [Funktionen und Nachweise](alpha-status.md#verzeichnis-der-integrationen--integrations-directory). Die GitHub App, n8n und die Webhooks auf dieser Seite sind bisher nur simuliert geprüft.

## GitHub App einrichten

1. Erstelle eine GitHub App. Gib ihr Schreibrechte für **Contents** und **Pull requests** sowie Leserechte für **Issues**, **Checks** und **Commit statuses**. GitHub fügt Leserechte für **Metadata** hinzu. Der optionale beidseitige Issue-Abgleich braucht zusätzlich Schreibrechte für **Issues**. Für diesen Ablauf genügt die periodische Abfrage des PR-Status.
2. Installiere die App auf GitHub mit **Only select repositories**. Speichere die App-ID, die Installations-ID aus der URL der Installation und einen privaten Schlüssel im PEM-Format. Öffne in Runlane **Einstellungen → GitHub App und Webhooks** und verbinde die Installation. Der Schlüssel liegt im Runlane-Tresor.
3. Prüfe die angezeigten Berechtigungen. Gib das gewünschte Repository frei und verknüpfe es mit einem Projekt. Wähle ein offenes Issue und erstelle den Entwurf. Eine erneute Auswahl desselben Issues öffnet dieselbe Karte.
4. Prüfe den Entwurf und starte ihn über einen eingebetteten oder gekoppelten Runner. Der Runner lädt den Quellcode mit Leserechten. Runlane prüft vor Push und PR-Erstellung die Freigabe und stellt pro Vorgang ein auf das Repository beschränktes GitHub-Token aus. Der PR-Text enthält einen Verweis auf das Issue. Der PR zeigt CI-Checks im Runlane-Prüfbericht. Über **Auf GitHub kommentieren** kannst du Rückmeldung zum PR senden.
5. Entferne den Haken neben einem Repository, um die Runlane-Freigabe zu entziehen. Ein bereits ausgeführter Push bleibt bestehen. Weitere Runner-Vorgänge und GitHub-Zugriffe über Runlane benötigen eine gültige Freigabe. Unter GitHub lässt sich der Zugriff der Installation auch direkt entziehen. Nach Änderungen des GitHub-Repository-Katalogs oder der Berechtigungen wähle **GitHub-Rechte und Repositories aktualisieren**.

Die GitHub App ist für bestehende Repositories mit normalen Code-Läufen vorgesehen. Der Cloud-Executor und die automatische Erstellung neuer GitHub-Repositories verwenden eigene GitHub-Zugänge. Bereits ausgestellte GitHub-Tokens behalten bis zum GitHub-seitigen Entzug oder Ablauf ihre von GitHub erteilten Rechte. Runlane gibt nach dem lokalen Entzug keine neuen Zugangsdaten dafür aus.

## Ereignisse an n8n senden

1. Richte unter **Integrationen** einen n8n-Cloud-Zugang ein und prüfe ihn.
2. Aktiviere in n8n einen Workflow mit einem **Webhook**-Trigger für `POST`. Verwende die Produktions-URL und aktiviere die Ausgabe des unveränderten Request-Bodys für die Signaturprüfung.
3. Wähle in Runlane **Einstellungen → GitHub App und Webhooks → Ereignisse an n8n senden**. Gib den Pfad aus der Produktions-URL ab `/webhook/` ein, wähle Projekt und Ereignisse und kopiere den einmalig angezeigten Signaturschlüssel in die Zugangsdaten des empfangenden Workflows.
4. Prüfe die Signatur, bevor der Workflow den Inhalt verwendet. Speichere `id` zusammen mit der Wirkung dauerhaft, damit eine erneute Zustellung dieselbe Wirkung hat. Antworte mit `2xx`, sobald der Workflow die Zustellung dauerhaft verarbeitet oder für die Verarbeitung gespeichert hat.

Jede Zustellung enthält die Versionsnummer `1`, eine stabile `id`, den Ereignistyp `type`, `occurred_at`, `project_id`, `card_id`, einen relativen `path` und gegebenenfalls `run_id`. Typen sind `question.requested`, `run.failed` und `review.requested`.

Bei Netzwerkfehlern, HTTP 408, 425, 429 oder 5xx versucht Runlane die Zustellung bis zu fünfmal mit ansteigenden Wartezeiten. Im **Zustellprotokoll** kannst du fehlgeschlagene Zustellungen mit derselben Ereignis-ID erneut anstoßen. Ein geänderter oder nicht mehr geprüfter n8n-Zugang muss vor dem Wiederholen erneut am selben Cloud-Mandanten verifiziert werden. Abgeschlossene Zustellungen sind 30 Tage im Zustellprotokoll verfügbar. Das Audit-Protokoll verwendet die konfigurierte Aufbewahrungsfrist.

## Entwürfe per Webhook empfangen

Wähle **Anfragen für Entwürfe empfangen**, lege das Zielprojekt fest und speichere den einmalig angezeigten Signaturschlüssel im sendenden Workflow. Sende einen `POST` mit `Content-Type: application/json` an die angezeigte Runlane-Adresse. Eine erfolgreiche Antwort enthält `card_id` und `duplicate`. Ein Ereignis erstellt einen Kartenentwurf in einer offenen Spalte ohne Startautomatik. Verwende für jede fachliche Anfrage dieselbe Ereignis-ID, auch wenn der sendende Workflow sie nach einem Verbindungsfehler wiederholt.

```json
{
  "version": 1,
  "type": "draft.requested",
  "id": "support-case-825",
  "title": "Rückruf planen",
  "body": "Terminvorschlag für nächste Woche prüfen."
}
```

Für beide Richtungen umfasst die Signatur die dezimale Unix-Zeit in Sekunden, einen Punkt und die exakten UTF-8-Bytes des Request-Bodys. Ein Sender schreibt die Zeit in `X-Runlane-Timestamp` und den hexadezimalen HMAC-SHA256 mit dem Präfix `sha256=` in `X-Runlane-Signature`. Der Empfänger verwendet denselben Schlüssel, vergleicht den HMAC in konstanter Zeit und prüft das Zeitfenster von fünf Minuten. Bei einer erneuten Zustellung verwendet der Sender einen aktuellen Zeitstempel und dieselbe Ereignis-ID. Für ausgehende Ereignisse steht die ID zusätzlich in `X-Runlane-Event-Id`.
