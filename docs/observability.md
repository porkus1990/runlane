# Prometheus und Grafana für Runlane

Die Installation behält ihren bisherigen privaten Metrikpfad `GET /metrics` mit `WERKBANK_METRICS_TOKEN`. Für ein Projekt erhält Prometheus einen getrennten Scrape-Job mit `metrics_path: /metrics`, dem Parameter `project` (Projekt-ULID) und `authorization.credentials_file` für das projektgebundene Scrape-Token. Verwende TLS und getrennte Tokens. Als Scrape-Intervall ist eine Minute vorgesehen. Prometheus sollte die von Runlane gelieferten Labels `runlane_project` und `service` beibehalten. Hinterlege für den Scrape-Job das zusätzliche Label `runlane_diagnostics_url` mit der internen Dashboard-Adresse `https://RUNLANE-HOST/system`.

## Aktivierung und Rollen

Ohne `WERKBANK_OBSERVABILITY_TARGETS` werden keine Projekte für Monitoring freigeschaltet. Die Variable enthält eine JSON-Liste mit genau einem Eintrag je aktivem Projekt. Die Variablenwerte gehören in die private Dienstkonfiguration und die Tokens sollten zufällig erzeugt und mit mindestens 32 Zeichen gesetzt werden. Folgende Struktur ist ein Einrichtungsbeispiel mit Platzhaltern.

```json
[
  {
    "project": "01J00000000000000000000001",
    "service": "runner",
    "scrapeToken": "REPLACE_WITH_RANDOM_SCRAPE_TOKEN",
    "prometheus": {
      "baseUrl": "https://prometheus.example.invalid",
      "token": "REPLACE_WITH_PROMETHEUS_READ_TOKEN"
    },
    "grafana": {
      "baseUrl": "https://grafana.example.invalid",
      "token": "REPLACE_WITH_GRAFANA_DASHBOARD_READ_TOKEN",
      "folder": "approved-folder-uid",
      "dashboard": "runlane-operations",
      "datasource": "runlane-prometheus",
      "contact": "project-runlane",
      "contactToken": "REPLACE_WITH_RANDOM_WEBHOOK_TOKEN",
      "column": "01J00000000000000000000003"
    }
  }
]
```

`prometheus` und `grafana` können unabhängig entfallen. Die Grafana-Konfiguration aktiviert den lesenden Link und den empfangenden Kontaktpunkt. Die Spalte muss zum Projekt gehören. Unter **Einstellungen → Überwachung** wählen Besitzer das Projekt, die Messgröße und den Zeitraum. Prometheus wird ausschließlich über die feste Liste der Zeitreihen abgefragt. Fehlende und über 120 Sekunden alte Messwerte erscheinen als Messlücke. Zugangstoken bleiben im Server.

Die projektbezogene Runner-Metrik zählt registrierte Runner mit einem gültigen, dem Projekt zugeordneten Runner-Token. Die Metrik zum letzten automatischen Backup misst die installationsweite Sicherung, die das freigegebene Projekt enthält. Die Laufdauer ist der Mittelwert abgeschlossener Läufe mit Start- und Endzeit der vergangenen Stunde. Die Kostenabdeckung ist der Anteil der beendeten, gestarteten Läufe mit bestätigter finaler Kostenbuchung. Ohne bestätigte Buchung fehlt die Kostenmessreihe.

## Dashboard und Alarmrückkanal

Importiere [Dashboard-Version 1](../deploy/enterprise/runlane-operations.dashboard.json) in den freigegebenen Grafana-Ordner. Verknüpfe alle Messpaneele mit der projektspezifischen Prometheus-Quelle. Ordner- und Quellenberechtigungen in Grafana müssen diese Quelle auf Daten des freigegebenen Projekts beschränken. Vergib dem Servicekonto das Leserecht für das Ziel-Dashboard im freigegebenen Ordner. Eigene Dashboards und Quellen benötigen jeweils ihre eigene eindeutige UID. Runlane prüft am Grafana-Endpunkt sowohl den Ordner und die Dashboard-UID als auch die in den Panels angegebene Quellen-UID. Grafana prüft beim Öffnen des Links die Rechte des aufrufenden Kontos.

Lade die [Alarmregeln](../deploy/enterprise/alerts.yml). Leite die projektgebundenen Alarme `RunlaneQueueBlocked` und `RunlaneRunnerHeartbeatMissing` über einen Grafana-Webhook-Kontaktpunkt weiter. Verwende als Namen den konfigurierten Wert `contact`, die URL `https://RUNLANE-HOST/api/observability/PROJECT_ULID/grafana/alerts`, Bearer-Authentifizierung mit `contactToken` und aktivierte Entwarnungen. Übermittle das Standard-Grafana-Webhook-Format mit den Labels `runlane_project` und `service`. Stelle die Routing-Regel so ein, dass beim Kontaktpunkt nur die zwei hier genannten Alarme für dieses Projekt ankommen. Der erste Alarm erzeugt eine Störungskarte. Die Entwarnung wird auf derselben Karte vermerkt. Wiederholungen verwenden die vorhandene Karte. Anbietertexte und Links werden verworfen.

## Schnittstellen und Rückweg

Die Adapter bei Runlane deklarieren `read`. Abgefragt werden die stabile Prometheus-HTTP-API v1 (`GET /api/v1/query_range`) und die Grafana-Dashboard-HTTP-API (`GET /api/dashboards/uid/:uid`). Die Endpunkte und die Webhook-Nutzlast sind in der [Prometheus-API](https://prometheus.io/docs/prometheus/latest/querying/api/), in der [Grafana-Dashboard-API](https://grafana.com/docs/grafana/latest/developers/http_api/dashboard/) und unter [Grafana Webhook](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/) dokumentiert. Es wird keine Anbieterantwort dauerhaft gespeichert. Die Karte enthält die Mindestdaten zur Zuordnung und bleibt lokal lesbar.

Für den Rückweg den betreffenden Projekteintrag oder dessen Anbieterabschnitt aus der privaten Dienstkonfiguration entfernen und den Runlane-Dienst neu starten. Bestehende Störungskarten bleiben erhalten. Den projektgebundenen Scrape und den Kontaktpunkt im lokalen Testprofil deaktivieren. Die eigenständige Anbieterprüfung ist Gegenstand von V29 und V30.

## English operation

Choose **Settings → Monitoring**, select a project and time window, and select a metric. “No measurement” indicates a gap. The open-dashboard action checks the provider-side folder, dashboard and data-source UIDs before including the selected time window and configured service in the link. Grafana applies your own viewing permissions when you open it. To disable a project, remove its configuration entry and restart Runlane. Previous incident cards retain their matching resolution records.
