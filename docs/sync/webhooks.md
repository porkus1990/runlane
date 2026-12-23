# Sync: Webhooks

Status: Paket SY-5. Vertrag: [Konnektor-Vertrag](vertrag.md), Motor: [Abgleich-Motor](motor.md). Code: `apps/server/src/sync/webhooks.ts`, `apps/server/src/modules/sync-hooks.ts`.

Ein Webhook sagt Runlane nur: „Schau noch einmal nach.“ Ein echter Aufruf plant **einen Pull dieses Links**. Nichts aus dem Inhalt des Aufrufs wird je in eine Karte übernommen; Daten kommen nur über `pull` des Konnektors.

## Einrichten

1. Der Konnektor muss die Fähigkeit `webhook` haben (Methode `verifyWebhook`).
2. Leitung oder Besitzer rufen `POST /api/v1/projects/:id/sync-links/:link/webhook-secret` auf. Die Antwort enthält die Adresse (`…/api/v1/sync/hooks/<Link>`) und das Geheimnis. Das Geheimnis wird **nur dieses eine Mal** angezeigt; es liegt verschlüsselt im Tresor (Verbindungstyp `sync_webhook`) und nie im Klartext in der Datenbank.
3. Adresse und Geheimnis im anderen System eintragen. Ein erneuter Aufruf erneuert das Geheimnis (das alte gilt sofort nicht mehr); `DELETE` schaltet den Webhook ab.

Adresse und Geheimnis sind je Link verschieden. Die Adresse muss von außen erreichbar sein (`RUNLANE_PUBLIC_URL`).

## Was geprüft wird

- Der Aufruf braucht keine Sitzung und kein Token, nur die Signatur. Der Konnektor prüft sie mit `verifyWebhook(request)`; `request.secret` ist das Geheimnis des Links, `request.body` der rohe Text (höchstens 1 MiB). Er liefert `valid` und optional `deliveryId` und `boardIds` (Boards, die sich geändert haben; gehört das Board des Links nicht dazu, gibt es keinen Pull).
- **Einheitliche Antwort:** unbekannter Link, abgeschalteter Webhook, pausierter Link oder Quelle, Konnektor ohne Fähigkeit und falsche Signatur antworten alle mit `404`. So verrät die Antwort nicht, welche Links es gibt.
- **Wiederholung:** Eine bekannte Liefer-ID (`deliveryId`) plant keinen weiteren Lauf. Der Speicher liegt im Arbeitsspeicher, je Link 24 Stunden und höchstens 1000 Einträge; nur echte Aufrufe werden gemerkt. Nach einem Neustart kann eine alte, noch gültige Lieferung einen zusätzlichen Pull auslösen, mehr nicht.
- **Drosselung:** Je Link höchstens ein ausgelöster Pull in 10 Sekunden; weitere Aufrufe im Fenster werden zu einem Pull am Ende des Fensters zusammengefasst. Läuft der Link schon, übernimmt der Motor (`busy`).
- Raten-Grenze je Absender wie beim Git-Webhook (600 pro Minute).

## Beobachten

- Kennzahl `runlane_sync_webhooks_total{result}` mit `accepted`, `replay`, `throttled`, `rejected` (Signatur falsch) und `not_found` (alles andere).
- Kein Audit-Eintrag je Aufruf (Lärm). Audit nur für `sync.webhook_secret_created` und `sync.webhook_secret_removed`, ohne Geheimnis.
- Diagnosehinweis `sync_webhook_rejected`, wenn in 24 Stunden mindestens 20 Aufrufe mit falscher Signatur bei einem eingerichteten Webhook ankamen (falsches Geheimnis im anderen System oder Ausprobieren). Der Zähler liegt im Arbeitsspeicher.

## Hinweise für Konnektor-Autoren

`verifyWebhook` darf bei falscher Signatur nicht werfen, sondern liefert `valid: false`. Die Signatur gegen den rohen Body mit `request.secret` prüfen (konstante Zeit), das Geheimnis nie loggen oder weitergeben. Fehlt `secret`, ist der Webhook nicht eingerichtet: `valid: false`.

Grenzen: Der Body wird als UTF-8-Text weitergegeben; Systeme, die Bytes ungültigen UTF-8 signieren, sind so nicht prüfbar. Das Löschen eines Links entfernt den Verbindungseintrag des Geheimnisses nicht; er ist wirkungslos und kann unter Verbindungen gelöscht werden.
