# Projektautomatik

Alle Aufrufe erfordern eine Sitzung im regulären Arbeitsbereich. Lesende Projektmitglieder können den Status sehen. Änderungen erfordern eine Besitzersitzung. Bei einem Konflikt mit einer neueren Version liefert der Server HTTP 409. Ein Import oder eine Änderung der Spaltenzuordnung allein startet keine Arbeit.

| Methode und Pfad | Verhalten |
| --- | --- |
| GET /api/projects/:id/automation | Gibt die Richtlinie, Befugnisse, Anzahl vorhandener und aktiver Karten sowie den Stand der Aufträge zurück. |
| POST /api/projects/:id/automation/preview | Prüft eine vollständige Richtlinie gegen die aktuelle Version ohne sie zu speichern. |
| PUT /api/projects/:id/automation | Speichert eine versionierte Richtlinie. Fachliche Änderungen entwerten frühere Mandate. Eine Pause stoppt neue Vergaben. |
| GET /api/cards/:id/automation | Gibt Richtlinie und aktuellen Auftrag zurück. |
| POST /api/cards/:id/automation | Erfordert action, version, policy_version und operation_id. Für start, start_series und retry zusätzlich updated_at der gelesenen Karte mitsenden. pause, resume, revoke und cancel betreffen nur die angegebene Version. |
| POST /api/plans/:id/automation | Beauftragt die bereits bestätigte und in Karten überführte Planrevision mit revision, policy_version und operation_id. Die Regeln für unabhängige Übergaben gelten weiterhin. |
| GET /api/projects/:id/automation/sentry | Zeigt verfügbare Projektbindungen und überwachte Gruppen nur für Besitzer. |
| POST /api/projects/:id/automation/sentry | Bindet eine bestätigte Gruppe und Release an die aktuelle Projektregel. |
| DELETE /api/projects/:id/automation/sentry/:watchId | Entzieht die Freigabe zur Überwachung. |

Die Freigabe einer wiederkehrenden Vorlage erfordert `start_series`. Das Erteilen eines Einzelauftrags auf einer Serie wird abgelehnt. Eine Antwort auf eine Auftragsfrage bindet der Client mit `question_id` an die aktuelle Frage. GET und PUT `/api/me/notifications` gelten jeweils für das angemeldete Konto. Die optionalen Felder `events.daily` und `events.quiet` steuern die Tagesübersicht und die Ruhezeit. `from` und `until` sind unterschiedliche ganze UTC-Stunden zwischen 0 und 23.

Ausführliche Felder stehen in der [OpenAPI-Beschreibung](openapi.json). Bei ausbleibender Antwort dieselbe Vorgangskennung und dieselben Eingaben verwenden. Eine Wiederholung liefert den aktuellen Zustand, ohne den Befehl erneut auszuführen.
