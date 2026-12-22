# Sentry-Fehlergruppen in Runlane

1. Öffne **Integrationen → Sentry** als Workspace-Inhaber. Gib den Organisationsslug, den Sentry-Projektslug, das Runlane-Zielprojekt und ein Lesetoken ein. **Verbinden** prüft die Projektbindung. Für ein bestehendes Konto ohne Bindung ergänze die drei Felder im selben Dialog und gib das Lesetoken erneut ein.
2. Wähle unter **Einstellungen → Tickets, Wissen und Chat** den Sentry-Zugang. Gib die numerische Gruppen-ID ein und öffne die Vorschau. **Gruppe in Sentry öffnen** führt zur Quelle. Sentry prüft dort den eigenen Benutzerzugriff.
3. Lege die Karte an oder aktualisiere die verknüpfte Karte. Runlane übernimmt Gruppen-ID, Häufigkeit, letzte Sichtung, Release und Zustand. Ein steigender Zähler erhält einen Pfeil. Eine von Sentry gemeldete Regression oder der Wechsel von erledigt zu ungelöst erhält die Markierung **Regression**. Eine identische Wiederholung behält die Markierung.

**English** · Open **Integrations → Sentry** and enter the organization slug, Sentry project slug, Runlane destination project and read token. For a legacy account, update the existing connection in the same dialog. In **Settings → Tickets, knowledge and chat**, select the account, enter the numeric issue ID and preview the source. Use **Open group in Sentry** to inspect the group, or refresh its linked card with the new metadata.

## Adaptervertrag

| Fähigkeit | Umfang |
| --- | --- |
| `probe` | `GET /api/0/projects/{organization}/{project}/` gegen Sentry Cloud prüft den exakt gebundenen Projekt-Slug. |
| `listTargets` | Das gespeicherte Ziel besteht aus einer Sentry-Organisation, einem Sentry-Projekt und einem Runlane-Projekt. Die Gruppe wird per ID gewählt. |
| `read` | `GET /api/0/organizations/{organization}/issues/{issue_id}/` prüft Gruppen-ID sowie Projekt-ID und -Slug gegen das Projekt. Das Token benötigt `project:read` und `event:read`. |
| `preview` | Die Vorschau bindet Gruppe, Ziel, Projekt und Verbindungsversion. Bestätigte Aktualisierungen ändern ausschließlich die lokale Karte und deren Verknüpfung. |
| `revoke` | Das Entfernen des Zugangs unter **Integrationen → Sentry** beendet weitere Abrufe. Bestehende Karten und Quellenverweise bleiben lesbar. |

Der Adapter verwendet den festen API-v0-Ursprung `https://sentry.io` mit Bearer-Authentifizierung und verweigert Weiterleitungen. Die Gruppen-ID, der Kurzschlüssel, der Zähler, die letzte Sichtung, das Release und der Zustand kommen aus einer Feldfreigabeliste. Runlane erstellt den Kartentitel aus der Gruppenkennung und den Quellenlink aus der geprüften Organisation und ID. Die App ruft ausschließlich Projekt- und Gruppendetails ab. Ereignisse, Ereignistitel, HTTP-Anfragen, Cookies, Stacktraces und Aktivitätsdaten verbleiben in Sentry. Die Karte behält die freigegebenen Metadaten nach den vorhandenen Projekt- und Kartenregeln.

Die lokalen Vertragsfälle verwenden ausschließlich synthetische Antworten für Projektprüfung, wiederholte Übernahme, Regression, zunehmende Häufigkeit, Altverknüpfungen, fremdes Projekt, Leerdaten, abgelaufenes Token, Rechteentzug, Rate-Limit und geänderte Zugangsdaten. Bei HTTP 429 erhält die API einen numerischen Wiederholungshinweis, sofern Sentry ihn liefert. Der Adapter wiederholt Abrufe dabei nicht automatisch. Die Anbieterprüfung für Tokenvarianten, Regionsverhalten, Quoten und Aufbewahrung folgt in V09.

- [Sentry API · Retrieve a Project](https://docs.sentry.io/api/projects/retrieve-a-project/)
- [Sentry API · Retrieve an Issue](https://docs.sentry.io/api/issues/retrieve-an-issue/)
- [Sentry API · Permissions and Scopes](https://docs.sentry.io/api/permissions/)
