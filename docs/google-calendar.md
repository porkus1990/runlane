# Google Kalender / Google Calendar

| Werkzeug / Tool | Fähigkeit / Capability | Google-Recht / Google grant |
| --- | --- | --- |
| `google-calendar.list_events`, `google-calendar.read_event` | Einzeltermin, Serie und Wiederholung erkennen. / Identify standalone events, series and occurrences. | `calendar.events.readonly` oder / or `calendar.events`, Kalenderrolle / calendar role `reader`, `writer` oder / or `owner` |
| `google-calendar.preview_event` | Terminfenster, Zeitzone, Dauer, Teilnehmer und bei Schreibrecht Konfliktstatus anzeigen. / Show event window, zone, duration, attendees and, with write access, conflict status. | Wie Lesen / Same as reading |
| `google-calendar.create_event` | Einzeltermin nach Einzelbestätigung erstellen. / Create a standalone event after individual approval. | `calendar.events`, `writer` oder / or `owner` |
| `google-calendar.move_event`, `google-calendar.delete_event` | Einzeltermin mit bestätigter Version verschieben oder entfernen. / Move or remove a standalone event with a matching revision. | `calendar.events`, `writer` oder / or `owner` |

## Bedienung

Aktiviere das Kalender-Plugin unter Einstellungen und wähle nur die benötigten Werkzeuge für die Aktionskarte. Verwende bei einer Änderung zuerst `read_event` und übernimm dessen `revision` als `expected_revision`. Prüfe vor dem Erstellen mit `preview_event` Teilnehmer und Zeit. Für Zeiten rund um die Zeitumstellung gib je Zeitpunkt den tatsächlichen RFC3339-Zeitversatz an, etwa `2026-10-25T02:10:00+02:00` und `2026-10-25T02:40:00+01:00`. Die Dauer beträgt 90 Minuten. Einladungen und Änderungen mit Benachrichtigungen brauchen eine Einzelbestätigung. Bei Konflikten oder veralteter Version lade eine neue Vorschau. Serien und ihre Wiederholungen lassen sich anzeigen.

Zum Trennen in Runlane deaktiviere das Kalender-Plugin. Die geteilte Google-Verbindung bleibt für Gmail verfügbar. Google-seitiger Entzug des Kalenderrechts gehört zur Anbieterprüfung.

## Operation

Enable the Calendar plugin in Settings and select the tools required by the Action card. Before a change, call `read_event` and reuse its `revision` as `expected_revision`. Before creating an event, use `preview_event` to check attendees and time. Around a clock change, provide each time's actual RFC3339 offset. The interval from `2026-10-25T02:10:00+02:00` to `2026-10-25T02:40:00+01:00` takes 90 minutes. Invitations and updates with notifications require individual approval. Refresh the preview if the calendar reports a conflict or stale revision. Series and occurrences are available for inspection.

To disconnect Calendar in Runlane, disable the Calendar plugin. The shared Google connection remains available to Gmail. Google-side revocation is part of provider verification.

## Lokale Prüfung / Local verification

Die anonymisierten Fixtures ersetzen Google Calendar API v3. Leserechte stammen aus `events.list` (`accessRole`), Versionsprüfungen aus `events.get` (`etag`) und `If-Match` bei `events.patch` und `events.delete`. Der Kalender wird direkt vor dem Schreiben auf Belegung geprüft. Parallele externe Eintragungen zwischen Abfrage und Erstellung bleiben möglich. Der Adapter sperrt nach unklarem Schreibergebnis innerhalb des laufenden Prozesses weitere Schreibvorgänge für dieselbe Kalender-ID. Eine stabile `operation_id` setzt für neue Termine eine feste Anbieter-ID. Prozessübergreifende Quittung und Anbieterprüfung stehen aus.

Anonymous fixtures replace the Google Calendar API v3. Read permissions come from `events.list` (`accessRole`), and revision checks use `events.get` (`etag`) plus `If-Match` for `events.patch` and `events.delete`. The adapter checks for conflicts just before writing. An external event may still be added between the check and creation. After an uncertain write, the live adapter process blocks further writes for that calendar ID. A stable `operation_id` supplies a consistent provider ID for new events. Persistent reconciliation and provider verification are pending.
