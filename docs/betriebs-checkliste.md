# Betriebs-Checkliste vor dem Pilot

[English](en/operations-checklist.md) · [Stand und Grenzen](enterprise.md#stand-und-bekannte-grenzen) · [Betrieb](betrieb.md) · [Prüfunterlagen](pruefung/architektur.md)

Diese Liste ist für Betreiber, die Runlane (Alpha 2) in einem kontrollierten Pilot einsetzen. Sie ersetzt weder die Betriebsdokumentation noch ein unabhängiges Audit; es gibt noch keines. Jede Zeile nennt, wo die Funktion beschrieben ist und wie du sie prüfst. Alle Hostnamen und Werte sind Beispiele (`board.example.org`). Hake nur ab, was du selbst geprüft hast, und trage das Ergebnis in das [Abnahmeprotokoll](pruefung/abnahmeprotokoll-vorlage.md) ein.

Befehle mit `docker compose` setzen die mitgelieferte `docker-compose.yml` bzw. `docker-compose.vps.yml` voraus. Der Dienst heißt `runlane`.

## 1. Zuschnitt und Netz

- [ ] **Eine Instanz je Vertrauensbereich.** Unterschiedliche Kunden oder Teams, die einander nicht vertrauen, bekommen getrennte Instanzen, Runner, Schlüssel, Speicher und Netzsegmente (Mehrmandantenbetrieb ist nicht vorgesehen). Doku: [Zugriff](enterprise.md#zugriff), [Plan](enterprise-plan.md). Prüfung: Inventarliste Instanz ↔ Team ↔ Runner ↔ Schlüssel führen.
- [ ] **Reverse-Proxy mit TLS.** Caddy-Beispiel in `deploy/Caddyfile` ([VPS mit Domain und TLS](betrieb.md#vps-mit-domain-und-tls)). Prüfung: `curl -sI https://board.example.org/health` liefert 200; `http://` leitet auf https um.
- [ ] **HSTS.** Runlane sendet `Strict-Transport-Security` selbst, sobald `RUNLANE_PUBLIC_URL` mit `https://` beginnt (nicht zusätzlich im Proxy setzen). Prüfung: `curl -sI https://board.example.org/ | grep -i strict-transport`.
- [ ] **`RUNLANE_PUBLIC_URL`** auf die öffentliche HTTPS-Origin ohne Pfad setzen und, falls eine zweite Adresse nötig ist, **`RUNLANE_ALLOWED_ORIGINS`** (kommagetrennt, nur HTTPS-Origins). Doku: [Browser-Schutz](betrieb.md#browser-schutz-herkunft-und-cookie). Prüfung: Anmeldung im Browser funktioniert; eine schreibende Anfrage mit Sitzungs-Cookie und fremdem `Origin`-Header (z. B. `https://fremd.example.net`) wird mit `auth.bad_origin` abgelehnt.
- [ ] **`RUNLANE_TRUST_PROXY`** passend zum Proxy setzen, damit Anmeldeschutz und Anfragelimits die echte Client-Adresse sehen. Prüfung: Startlog enthält keine Warnung zu `X-Forwarded-For`.
- [ ] **`/metrics` nie öffentlich.** Das Caddy-Beispiel antwortet dort mit 404. Prüfung: `curl -s -o /dev/null -w '%{http_code}' https://board.example.org/metrics` ergibt 404.
- [ ] **Port-Bindung.** Der lokale Docker-Port ist an Loopback gebunden; nur der Proxy ist von außen erreichbar. Prüfung: `ss -tlnp` auf dem Host.

## 2. Geheimnisse und Schlüssel

- [ ] **Geheimnisse aus Dateien** (`<NAME>_FILE`, Rechte `0400`/`0600`) statt Umgebungsvariablen: Master-Key, OIDC-Client-Secret, Metrik-Token. Beispiel: `docker-compose.secrets.example.yml`. Doku: [Geheimnisse aus Dateien](betrieb.md#geheimnisse-aus-dateien). Prüfung: Start ohne Warnung zu Dateirechten; `docker compose exec runlane env | grep -i key` zeigt keinen Schlüsselwert.
- [ ] **Externer Master-Key.** `RUNLANE_REQUIRE_EXTERNAL_KEY=1` setzen, damit der Server ohne Schlüssel außerhalb des Datenvolumens nicht startet. Doku: [Master-Key](betrieb.md#master-key). Prüfung: Start ohne Schlüssel bricht ab; im Datenverzeichnis liegt keine `master.key`.
- [ ] **Schlüssel getrennt sichern** (anderer Ort und andere Zugriffsrechte als die Datensicherung). Prüfung: Wiederherstellungstest (Abschnitt 8) gelingt nur mit dem Schlüssel.
- [ ] **Besitzerpasswort** nur für die Einrichtung (`RUNLANE_OWNER_PASSWORD[_FILE]`) und danach aus der Umgebung entfernen. Prüfung: keine Warnung im Startlog. Der Einrichtungs-Link steht auf stdout und in `setup-link.txt` (0600), nie im Log.
- [ ] **Keine Geheimnisse im Repository, in Compose-Dateien und Tickets.** Prüfung: `git grep -nE 'sk-ant|ghp_|BEGIN .*PRIVATE'` im eigenen Fork.

## 3. Anmeldung und Konten

- [ ] **OIDC** einrichten und testen, erst danach `RUNLANE_OIDC_REQUIRED=1`. Doku: [Firmenanmeldung](enterprise.md#firmenanmeldung). Setze `RUNLANE_OIDC_OWNER_SUB`, bei Bedarf `RUNLANE_OIDC_ACR_VALUES` und `RUNLANE_OIDC_MAX_AGE`. MFA erzwingt allein der Identitätsanbieter. Prüfung: Anmeldung eines Testkontos mit und ohne MFA; Systemdiagnose zeigt nicht `oidc_owner_unbound` nach der ersten Besitzeranmeldung. Nicht geprüft: Verhalten mit deinem konkreten IdP (nur synthetischer Anbieter im Test).
- [ ] **Rückfallkonto** für den Besitzer vorhalten, solange OIDC neu ist.
- [ ] **Passwörter:** Regeln sind serverseitig fest (12 Zeichen, Liste häufiger Passwörter). Von Besitzern vergebene Passwörter erzwingen den Wechsel beim ersten Login. Doku: [Passwörter](enterprise.md#passwörter). Prüfung: Testmitglied anlegen, einloggen, Wechsel wird verlangt.
- [ ] **Sitzungen:** `RUNLANE_SESSION_HOURS` (absolut) und `RUNLANE_SESSION_IDLE_MINUTES` (Leerlauf) auf eure Richtlinie setzen. Prüfung: Einstellungen unter „Konto“ zeigen die Sitzungsliste.
- [ ] **Rollen vergeben.** Neue Mitglieder starten ohne Projektzugriff; Rollen je Projekt prüfen (Betrachter, Entwicklung, Prüfung, Leitung). Prüfung: Test mit zwei Projekten und je einem Konto je Rolle.
- [ ] **Vieraugenprinzip** je Projekt entscheiden (Standard aus). Doku: [Vieraugenprinzip](enterprise.md#vieraugenprinzip).

## 4. Tokens

- [ ] **Token-Politik** festlegen: `RUNLANE_TOKEN_MAX_DAYS` (Standard 365), Rate-Limit `RUNLANE_TOKEN_RATE_PER_MINUTE` (gilt je Serverprozess). Doku: [Token-Politik](enterprise.md#token-politik). Prüfung: Ein Token ohne `expires_at` erhält 90 Tage; ein globales Schreib-Token wird ohne Bestätigung des Besitzers abgelehnt.
- [ ] **Bestehende Tokens inventarisieren.** Die Systemdiagnose zählt unbefristete, globale Schreib- und bald ablaufende Tokens sowie globale Runner-Tokens (`tokens_global_runner`). Ersetze sie durch befristete, projektgebundene. Prüfung: Einstellungen → Runner, Diagnose ohne Token-Hinweise.
- [ ] **Audit-Log** lesen: `token.used` zeigt die Nutzung (höchstens einmal je Stunde und Prozess). Doku: [Audit-Log lesen](enterprise.md#audit-log-lesen).

## 5. Runner und Worker

- [ ] **Eingebauten Runner ausschalten** (`RUNLANE_EMBEDDED_RUNNER=0`, Standard aus) und einen separaten Runner unter einem unprivilegierten Benutzer oder auf einem anderen Host betreiben. Doku: [Server und Agents trennen](betrieb.md#server-und-agents-trennen). Prüfung: Ohne Runner bleiben Aufträge `queued`.
- [ ] **Einmal-Worker** statt Dauer-Runner für fremden Code, mit Worker-Profil: Container schreibgeschützt, ohne Capabilities, ohne Docker-Socket, Zeit- und Speichergrenzen. Doku: [Einmal-Runner](enterprise.md#einmal-runner), [Worker-Betriebsprofil](betrieb.md#worker-betriebsprofil). Prüfung: `deploy/enterprise/check-worker.sh` (braucht Docker; ein Lauf auf dem Zielhost gehört ins Abnahmeprotokoll).
- [ ] **Egress über Allowlist-Proxy.** `--internal`-Netz plus Proxy (`deploy/enterprise/docker-compose.worker-egress.yml`), Allowlist klein halten. Bekannte Grenze: Die WebSocket-Verbindung des Runners zum Server geht direkt (Serverhost in `NO_PROXY`); nur Git und die Agent-CLI nutzen den Proxy. Prüfung: Aus einem Worker-Container im Worker-Netz ist ein nicht gelisteter Host nicht erreichbar (Verbindungsversuch scheitert), ein gelisteter über den Proxy schon.
- [ ] **Reaper** einrichten: `deploy/enterprise/worker-reap.sh` per Cron/Timer. Prüfung: `--dry-run` listet keine alten Container.
- [ ] **Reichweite der Schlüssel** auf „Nur für diese Projekte“ stellen. Doku: [Reichweite von Schlüsseln](enterprise.md#reichweite-von-schlüsseln). Prüfung: Diagnose ohne `secrets_all_runners`.
- [ ] **Grenzen für Läufe:** Projekt-Obergrenzen (Kosten, Laufzeit, Executor, Werkzeuge), Tages- und Projektbudget, `RUNLANE_PARKED_DAYS`. Doku: [Ausführungsgrenzen](enterprise.md#ausführungsgrenzen-je-projekt), [Kosten- und Umfangsgrenzen](enterprise.md#kosten--und-umfangsgrenzen). Prüfung: Testlauf mit absichtlich niedriger Grenze endet mit `budget_exceeded`.
- [ ] **Plugins:** nur geprüfte Plugins installieren, Quellenliste (`plugin_sources`) setzen. Es gibt keine Container-Isolation und `permissions` werden nicht erzwungen. Doku: [PLUGINS](PLUGINS.md). Prüfung: Diagnose ohne `plugin_sources_open`.

## 6. Daten, Aufbewahrung und Datenschutz

- [ ] **Aufbewahrungsfristen** entscheiden und setzen (Standard: aus, außer Zustellprotokoll 30 Tage): `RUNLANE_RETENTION_RUN_EVENTS_DAYS`, `RUNLANE_RETENTION_CARD_EVENTS_DAYS`, `RUNLANE_RETENTION_RUNS_DAYS`, `RUNLANE_AUDIT_RETENTION_DAYS`. Vor dem Audit-Löschen `RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR` setzen. Doku: [Aufbewahrung](betrieb.md#aufbewahrung). Prüfung: `POST /api/retention/preview` als Besitzer (Probelauf, löscht nichts); Diagnose ohne `retention_missing`.
- [ ] **Datenfluss dokumentieren** (Datenklassen, Anbieter, Regionen, Verantwortliche) auf Basis von [Datenfluss und Löschwege](datenfluss.md). Rechtstexte sind Sache des Betreibers.
- [ ] **Löschwege üben:** Mitglied entfernen oder anonymisieren, Export der personenbezogenen Daten, Projekt löschen. Doku: [Löschwege](datenfluss.md#löschwege), API [Team](api/team.md). Prüfung: Testmitglied anlegen, Daten exportieren, entfernen; danach kein Klartext im Verlauf.
- [ ] **Audit-Export** extern und schreibgeschützt ablegen (`GET /api/audit-log/export`). Die lokale Datenbank ist änderbar.
- [ ] **Anhänge:** Dateien an Karten liegen unter `<Daten>/attachments`; Plattenplatz und bei Bedarf Virenprüfung dafür eingeplant. Prüfung: **System** zeigt die Größe je Projekt.

## 7. Metriken und Alarme

- [ ] **`RUNLANE_METRICS_TOKEN`** (mindestens 32 Zeichen, besser als Datei) setzen und Prometheus im internen Netz einrichten. Doku: [Kennzahlen und Alarme](betrieb.md#kennzahlen-und-alarme). Prüfung: `curl -H "Authorization: Bearer $TOKEN" http://runlane:4317/metrics` im internen Netz liefert Kennzahlen; ohne Token 401/404.
- [ ] **Alarmregeln** `deploy/enterprise/alerts.yml` einbinden und Empfänger testen (künstlicher Alarm). Prüfung: Testalarm kommt an.
- [ ] **Bereitschaft:** `GET /ready` für Orchestrierung nutzen (Docker-`HEALTHCHECK` tut das). Schwellen `RUNLANE_READY_MIN_FREE_MB`/`RUNLANE_READY_MIN_FREE_PERCENT`. Doku: [Gesundheit und Bereitschaft](betrieb.md#gesundheit-und-bereitschaft).
- [ ] **Benachrichtigungen:** Zustellprotokoll in der Diagnose beobachten; Kanäle testen. Doku: [Benachrichtigungen](betrieb.md#benachrichtigungen-zustellung-und-wiederholung).

## 8. Backups

- [ ] **Automatische Sicherung** aktivieren und **Ziel außerhalb des Volumes** setzen (`RUNLANE_BACKUP_POST_COMMAND`). Bekannte Lücke: Die automatische Sicherung ist unverschlüsselt. Doku: [Sichern und Wiederherstellen](betrieb.md#sichern-und-wiederherstellen).
- [ ] **Verschlüsselte, signierte Sicherung** mit `deploy/enterprise/backup.sh` (`RUNLANE_RECIPIENT`, `RUNLANE_SIGNING_KEY`) auf ein getrenntes Dateisystem. Doku: [Externe Sicherung](enterprise.md#externe-sicherung-und-wiederanlauf). Prüfung: `deploy/enterprise/check-backup.sh`.
- [ ] **Restore-Test auf isoliertem Host** mit `RUNLANE_VERIFY_KEY` (erwarteter Fingerabdruck): `deploy/enterprise/restore-check.sh "$ARCHIVE" "$NEUES_VERZEICHNIS"`. Ein verändertes oder unsigniertes Archiv muss abbrechen (einmal absichtlich testen). Monatlich und vor Upgrades wiederholen; Dauer und Alter der Sicherung protokollieren.
- [ ] **Downgrade-Schutz kennen:** Eine Sicherung mit neuerem Schema wird auf älterem Code abgelehnt. Doku: [Schema-Version](betrieb.md#schema-version-und-downgrade-schutz).
- [ ] **Alarm bei fehlgeschlagener Sicherung** (`runlane_backup_failed`, `RunlaneBackupFailed`) getestet.

## 9. Logs und Container

- [ ] **Log-Limits:** Die Compose-Dateien setzen `json-file` mit `max-size: 10m`, `max-file: 5`. Bei eigenem Log-Treiber selbst begrenzen. Doku: [Logs](betrieb.md#logs). Prüfung: `docker inspect --format '{{.HostConfig.LogConfig}}' <Container>`.
- [ ] **Logs weiterleiten** an euer zentrales System; jede Zeile trägt `reqId`. Geheimnisse werden geschwärzt, Vollständigkeit ist nicht garantiert (kodierte Geheimnisse werden nicht erkannt).
- [ ] **Container-Härtung** aktiv lassen: `read_only`, `cap_drop: ALL`, `no-new-privileges`, Speicher-, CPU- und Prozessgrenzen. Doku: [Container-Härtung](betrieb.md#container-härtung). Prüfung: `deploy/enterprise/check-hardened.sh` nach `docker compose up --wait`.
- [ ] **Images aktuell halten;** Basis-Images sind per Digest gepinnt. Nach Updates die CI-Prüfungen des eigenen Forks bzw. die Abnahmeprüfungen aus [Abnahme auf einem Testsystem](enterprise.md#abnahme-auf-einem-testsystem) wiederholen.

## 10. Upgrade und Rückweg

- [ ] **Vor jedem Upgrade:** Version von Server und Runner notieren, Automatik pausieren, Sicherung plus Schlüssel getrennt ablegen. Doku: [Aktualisieren und zurückkehren](upgrade.md), [Wechsel von Alpha 1](enterprise.md#wechsel-von-alpha-1).
- [ ] **Upgrade auf einer Kopie proben** (`deploy/enterprise/check-upgrade.sh` mit `RUNLANE_PRIOR_IMAGE`). Runner vor dem Server aktualisieren ([Runner vor Server aktualisieren](upgrade.md#runner-vor-server-aktualisieren)).
- [ ] **Nach dem Upgrade von Alpha 1** Mitglieder und Rechte von Hand prüfen: Es gibt keine Meldung und kein Werkzeug für Mitglieder ohne Projektzugriff.
- [ ] **Rückweg geübt:** alte Version mit eigenem Snapshot und passendem Schlüssel starten; eine neuere Datenbank nie mit älterem Server öffnen. Doku: [Rückweg nach einem Update](upgrade.md#rückweg-nach-einem-update).
- [ ] **Umbenennung:** alte `WERKBANK_*`-Variablen und Namen laufen als Alias weiter (Startwarnung); auf `RUNLANE_*` umstellen. Doku: [Umbenennung](umbenennung.md).

## 11. Last und Kapazität

- [ ] **Lasttest** mit eigenen Zahlen auf der Zielhardware: `pnpm load:test` (Quellinstallation). Doku: [Lasttest](betrieb.md#lasttest). Das Ergebnis ist eine synthetische Messung ohne Kapazitätszusage; trage Latenz (p50/p95/p99), Fehlerrate und Speicher ins Abnahmeprotokoll ein.
- [ ] **Ein aktiver Server.** Zwei Server auf demselben Datenverzeichnis starten nicht (Einzelinstanz-Sperre). Hochverfügbarkeit gibt es nicht; Ausfallzeit und Wiederanlauf-Ziel mit dem Auftraggeber abstimmen.

## 12. Abgleich mit anderen Systemen (nur wenn genutzt)

- [ ] **Quellen nur durch den Besitzer**, je Quelle eine eigene Verbindung mit dem kleinstmöglichen Token (für `import` nur Lesen; Schreibrechte erst für `two_way`). Die Reichweite der Verbindung auf die nötigen Projekte begrenzen. Doku: [Sync](sync/README.md). Prüfung: Einstellungen → „Quellen für den Abgleich“; Diagnose ohne `secrets_all_runners`.
- [ ] **Richtung und Konfliktregel bewusst wählen:** Standard `import` und `manual`; `two_way` nur mit Allowlist schreibbarer Felder, bei `git-files` mit Pull-Request-Modus. Prüfung: je Link den Probelauf ansehen, bevor der erste Lauf startet.
- [ ] **Keine Auslöser-Spalten** in Zuordnungen (Freigabe `allow_trigger_columns` nur bewusst, steht im Audit-Log). Prüfung: Projekt-Dialog „Synchronisierung“; Audit-Log nach `sync.trigger_columns_allowed` durchsuchen.
- [ ] **Webhooks** (falls genutzt): `RUNLANE_PUBLIC_URL` stimmt, Geheimnis je Link, Diagnose ohne `sync_webhook_rejected`. Doku: [Webhooks](sync/webhooks.md).
- [ ] **Kennzahlen und Alarme:** `runlane_sync_*` werden gescrapt, die Regeln `RunlaneSync*` in `deploy/enterprise/alerts.yml` sind aktiv (`RunlaneSyncStale` nur, wenn alle Links einen Zeitplan haben). Doku: [Abgleich im Betrieb](betrieb.md#abgleich-mit-anderen-systemen). Prüfung: Diagnose ohne `sync_failing` und `sync_conflicts_open`.
- [ ] **Aufbewahrung** des Abgleichprotokolls (`RUNLANE_RETENTION_SYNC_RUNS_DAYS`, Standard 30) passt zur Richtlinie; Platz für den Mirror unter `<Daten>/sync/git-files` eingeplant. Doku: [Datenfluss](datenfluss.md#externe-systeme-als-quellen-und-empfänger).
- [ ] **Issue-Abgleich über den Motor** (`RUNLANE_ISSUE_SYNC_ENGINE`) erst nach Sicherung einschalten und die Unterschiede kennen; Rückweg: erst die Quellen löschen, dann die Variable entfernen. Doku: [Aktualisieren](upgrade.md#issue-abgleich-auf-dem-sync-motor-optional).
- [ ] **Nie in Produktion:** `RUNLANE_E2E_FAKE_SYNC` und `RUNLANE_LOAD_FAKE_SYNC` ungesetzt. Prüfung: `docker compose exec runlane env | grep FAKE_SYNC` bleibt leer.
- [ ] **Plugin-Konnektoren:** nur geprüfte Plugins aus der Quellenliste; ohne Container-Isolation haben sie technisch Netzzugang (Host-Liste wird nur über den Abrufer des Servers durchgesetzt). Doku: [PLUGINS](PLUGINS.md#sync-konnektoren).

## 13. Abschluss

- [ ] [Abnahmeprotokoll](pruefung/abnahmeprotokoll-vorlage.md) ausgefüllt, Restrisiken von Betreiber und Auftraggeber akzeptiert oder behoben.
- [ ] Ansprechpartner für Sicherheitsmeldungen und Supportweg festgelegt ([SECURITY.md](../SECURITY.md)).
