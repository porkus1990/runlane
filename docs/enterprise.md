# Alpha 2 im Team erproben

[English](en/enterprise.md) · [Plan und Abnahmekriterien](enterprise-plan.md) · [Sicherheitsmodell](sicherheit.md)

Die folgenden Funktionen gehören zum Quellstand für Alpha 2. Die Downloads von Alpha 1 enthalten sie noch nicht. Verwende Testdaten, ein vertrauenswürdiges Repository und eine Instanz je Vertrauensbereich. Ein unabhängiges Audit und die Abnahme beim Betreiber stehen aus.

## Wechsel von Alpha 1

1. Automatik pausieren. Offene Arbeiten aus den Worktrees sichern. Die genaue Version von Server und Runner dokumentieren. [Sicherung und Schlüssel](betrieb.md#sichern-und-wiederherstellen) getrennt aufbewahren.
2. Die neue Version auf einer Kopie starten. Die Migration ergänzt Identitäten, Mitgliedschaften und eine optionale Projektbindung für Tokens. Die erste Anmeldung nach dem Upgrade muss neu erfolgen. Vorhandene Mitglieder beginnen ohne Projektberechtigungen. Vorhandene Tokens bleiben global und müssen einzeln ersetzt werden.
3. Der eingebettete Runner ist jetzt standardmäßig aus. Ohne separaten Runner warten Aufträge. Den [separaten Runner](betrieb.md#server-und-agents-trennen) aktualisieren, ein projektbezogenes Token erstellen und einen Testlauf durchführen. Für eine isolierte Entwicklungsinstanz erlaubt `WERKBANK_EMBEDDED_RUNNER=1` den gemeinsamen Betrieb mit den Rechten des Servers.
4. Mitglieder und Rechte in **Einstellungen → Team und Projektzugriff** prüfen. Nach einem Test mit zwei Projekten alte Tokens widerrufen und die Automatik gezielt wieder starten.
5. Für einen Rückweg den neuen Dienst stoppen und den alten Stand aus dem vorherigen Snapshot mit dem dazugehörenden Schlüssel starten. Neuere Änderungen und externe Aktionen separat abgleichen.

Das Server-Image verwendet für npm-Pakete und Git-Plugins das mitgelieferte pnpm. Die Installation läuft ohne Installationsskripte in einem separaten Verzeichnis. Projektbezogene npm-Konfiguration und Git-Lockdateien werden dort nicht übernommen. Prüfe Plugins und ihre Abhängigkeiten vor dem Aktivieren. Die Docker-Images enthalten kein npm oder npx mehr. Baue erforderliche Werkzeuge in ein eigenes, geprüftes Runner-Image ein.

## Zugriff

| Rolle | Im zugewiesenen Projekt erlaubt |
|---|---|
| Betrachter | Projekt, Repository-Metadaten, Karten, Kommentare, Läufe, Ausgaben und Freigabevorschauen lesen |
| Entwicklung | Zusätzlich Karten bearbeiten, kommentieren, verschieben, Läufe starten, beantworten, wiederholen und abbrechen |
| Prüfung | Lesen, kommentieren, Freigaben entscheiden und fortsetzen, Pull Requests prüfen und kommentieren |
| Projektleitung | Entwicklung und Prüfung sowie Spaltenverwaltung |
| Besitzer | Alle Projekte und die Instanz verwalten, Verbindungen und Ausführungsregeln ändern, Läufe unterbrechen, Pull Requests zusammenführen |

Alle Rollen mit Lesezugriff können sensible Projektdaten sehen. Prüfung und Projektleitung können auch externe Aktionen freigeben. Für externe Agentenaktionen kann der Besitzer in den Projekteinstellungen eine unabhängige Freigabe einschalten. Dann darf ein Benutzer, der den Auftrag oder einen Vorgänger der Versuchskette eingereiht hat, diese Freigabe nicht selbst erteilen. Die Option ist standardmäßig aus. Technische Auslöser lassen sich nicht immer einer Person zuordnen. Abnahme und Merge behalten eigene Besitzerrechte. Die Rollen schließen einige globale Funktionen aus. Einzelne Bedienelemente können weiterhin sichtbar sein und beim Aufruf eine Ablehnung anzeigen. Der Server prüft die Berechtigungen bei jedem Zugriff.

Besitzer können Konten sperren und reaktivieren. Sperrung, Änderung und Entzug bestehender Rollen widerrufen alle Sitzungen der betroffenen Person. Unter **Konto** lassen sich eigene andere Sitzungen beenden. `WERKBANK_SESSION_HOURS` gilt absolut ab Anmeldung, standardmäßig 12 Stunden, zulässig sind 1 bis 720. Eine Änderung der Anmelderichtlinie beendet vorhandene Sitzungen beim Start.

`POST /api/api-tokens` akzeptiert neben Name und Scopes die Felder `project_id` und `expires_at`. Ohne Projektbindung gilt ein Token instanzweit. Verwende für Maschinen getrennte Tokens mit genau dem benötigten Scope und kurzer Laufzeit. Projektgebundene Runner erhalten keine globalen Importaufträge. Die Projektbindung eines Tokens begrenzt dessen Reichweite. Ein globaler Runner kann weiterhin Aufträge aus allen Projekten erhalten. Bei einer erforderlichen Trennung alle globalen Tokens widerrufen, eingebettete und Cloud-Ausführung deaktivieren und getrennte Hosts verwenden.

Besitzer können API-Tokens ohne Runner-Scope mit `POST /api/api-tokens/<id>/rotate` austauschen. Die Änderung übernimmt Projekt, Berechtigungen und Ablaufdatum, beendet alte Verbindungen und gibt den neuen Schlüssel einmalig aus. Runner-Zugänge werden über die dafür vorgesehene Gerätekopplung erneuert.

## Firmenanmeldung

Registriere einen vertraulichen OIDC-Client mit Authorization Code, PKCE S256, Client Secret Basic und Callback `https://<domain>/api/auth/oidc/callback`. Ein vorhandenes Besitzerkonto wird über das explizite Subjekt des Anbieters zugeordnet. Prüfe vorab, dass dieses Konto mit dem korrekten Besitzer eingerichtet wurde.

| Variable | Wert |
|---|---|
| `WERKBANK_PUBLIC_URL` | Öffentliche HTTPS-Origin ohne Pfad |
| `WERKBANK_OIDC_ISSUER` | Exakte HTTPS-Issuer-URL mit Discovery |
| `WERKBANK_OIDC_CLIENT_ID`, `WERKBANK_OIDC_CLIENT_SECRET` | Client-Zugang aus dem Secret-Store |
| `WERKBANK_OIDC_OWNER_SUB` | Exakter stabiler `sub` des Besitzers für diesen Client |
| `WERKBANK_OIDC_MFA_ACR` | Vom Anbieter bestätigter MFA-Wert des `acr`-Claims. Pflicht bei `WERKBANK_OIDC_REQUIRED=1`. |
| `WERKBANK_OIDC_MFA_MAX_AGE_SECONDS` | Höchstalter der bestätigten Anmeldung bei gesetztem MFA-ACR, standardmäßig 900 Sekunden |
| `WERKBANK_OIDC_REQUIRED` | Zunächst `0`, nach bestandenem Login-Test `1` für ausschließlich OIDC mit MFA |

Der Server prüft die signierte Identität, State, Nonce und die Zuordnung von Issuer und Subjekt. Mitglieder beim Besitzer mit ihrem eigenen Subjekt anlegen. Es gibt keine automatische Zuordnung nach E-Mail. MFA muss der Betreiber beim Identitätsanbieter erzwingen und den zugesicherten ACR-Wert testen. Bei gesetztem MFA-ACR prüft Runlane außerdem `auth_time` und beendet die Sitzung spätestens nach Ablauf des konfigurierten Alters. Der Besitzer kann die Anmeldung mit MFA im optionalen Modus testen und anschließend den Pflichtmodus aktivieren. Bei einer Störung im Pflichtmodus stellt der Betreiber die geprüfte OIDC-Konfiguration wieder her und dokumentiert die Maßnahme. Lokale Abmeldung beendet die Runlane-Sitzung. Bei externem Offboarding das Konto auch hier sperren. SAML, SCIM, IdP-Logout und automatische Verzeichnissynchronisierung sind offen.

## Einmal-Runner

`docker build --target worker -t runlane-worker .` erzeugt ein Basisimage mit Git, Node und Runner. Für echte Aufträge eine geprüfte Agent-CLI und kurzlebige Anmeldedaten bereitstellen. Keine Anmeldedaten ins Image einbauen. Nur für Aufgaben verwenden, deren Ergebnis vor dem Ende außerhalb des Workers gesichert wird. Lokale Branches, ungesicherte Änderungen und Agentensitzungen gehen beim Beenden verloren.

Das Skript [worker.sh](../deploy/enterprise/worker.sh) liest das Token von stdin und verwendet ein lokal verfügbares, per Digest festgelegtes Image. Es startet einen schreibgeschützten Container ohne Host-Verzeichnisse oder Docker-Socket. Die Variablen `RUNLANE_WORKER_CPUS`, `RUNLANE_WORKER_MEMORY_MIB`, `RUNLANE_WORKER_PIDS`, `RUNLANE_WORKER_DISK_MIB` und `RUNLANE_WORKER_RUNTIME_SECONDS` begrenzen CPU, Speicher, Prozesse, Arbeitsverzeichnis und Laufzeit. Standardwerte sind 2 CPUs, 2 GiB RAM, 256 Prozesse, 1 GiB Arbeitsverzeichnis und eine Stunde Laufzeit. Nach dem bestätigten Laufende, beim Ablauf der Frist sowie bei SIGINT und SIGTERM räumt das Skript seinen Container auf. Die Tokenlaufzeit wird separat verwaltet.

```sh
export RUNLANE_NETWORK=runlane-workers
export RUNLANE_WORKER_IMAGE="$(docker image inspect --format '{{.Id}}' runlane-worker)"
export WERKBANK_SERVER=https://board.example.org
deploy/enterprise/worker.sh < /run/secrets/runner-token
```

Der Betreiber legt das Netz vorher an und begrenzt ausgehende Verbindungen über Firewall oder Proxy. Ein eigenes Docker-Netz allein erlaubt üblicherweise Internetzugang. Unverschlüsseltes HTTP ist im Skript auf ein internes Docker-Netz für lokale Tests beschränkt. Der Einmal-Container ist für vertrauenswürdige Projekte vorgesehen. Für fremden Code verlangt das Projektprofil `isolated` eine separate kurzlebige VM und sperrt bis zu deren Verfügbarkeit den Start.

## Betrieb, Datenflüsse und Aufbewahrung

* Der Server speichert Board, Nutzer, Laufprotokolle, Anhänge, Plugins und verschlüsselte Verbindungsdaten. Der Runner verarbeitet Auftrag, Repository und benötigte Zugangsdaten. Die konfigurierten Anbieter erhalten je nach Lauf Quelltexte, Prompts und Ergebnisse. PRs, Kommentare, Benachrichtigungen, Webzugriffe und Plugin-Aktionen können weitere Daten nach außen senden.
* Vor dem Pilot Datenklassen, zulässige Anbieter, Regionen, Löschfristen, Verantwortliche und Exportziele dokumentieren. Produktivgeheimnisse und personenbezogene Inhalte aus Testdaten entfernen. Für die Löschung auch Git-Historie, Anbieterdaten, externe Exporte und Sicherungen berücksichtigen.
* `WERKBANK_METRICS_TOKEN` mit mindestens 32 zufälligen Zeichen aktiviert `GET /metrics` mit eigenem Bearer-Token. Nur über das interne Monitoring-Netz und TLS abrufen. [Prometheus-Regeln](../deploy/enterprise/alerts.yml) für den Job `runlane` einbinden. Alarmempfänger und Zustellung separat testen.
* Der Besitzer kann `GET /api/audit-log/export?limit=500` abrufen und mit `after=<next>` bis zum Ende fortsetzen. Für laufende Übertragung Seiten überlappend lesen und nach ID deduplizieren. Den Export extern schreibgeschützt aufbewahren. Die lokale Datenbank ist änderbar.
* `WERKBANK_AUDIT_RETENTION_DAYS` löscht nach dem Start und täglich ältere Audit-Ereignisse. Standardmäßig bleibt die Bereinigung aus. Vor Aktivierung Export und Frist bestätigen. Die Einstellung gilt ausschließlich für Audit-Ereignisse. Eine vollständige automatische Löschung aller Projekt- und Anbieterdaten ist offen.

## Externe Sicherung und Wiederanlauf

Für eine Quellinstallation unter Linux mit Git, Node, GnuPG und GNU tar den absoluten Datenpfad über `WERKBANK_DATA` setzen. Das Ziel `RUNLANE_ARCHIVE` muss auf einem getrennten Dateisystem liegen. Nur den überprüften öffentlichen Schlüssel auf dem Server importieren und den Fingerabdruck als `RUNLANE_RECIPIENT` setzen. Der Backup-Job benötigt ein privates temporäres Verzeichnis mit genügend Platz für den unverschlüsselten Snapshot. In Docker die Sicherung aus dem Volume über einen getrennten Backup-Prozess abholen. Die Skripte setzen einen lokalen Zugriff auf die Daten voraus.

```sh
deploy/enterprise/backup.sh
deploy/enterprise/restore-check.sh "$ARCHIVE" "$NEW_DIRECTORY"
```

Den ersten Aufruf extern planen und den zweiten auf einem isolierten Wiederherstellungshost mit privatem Entschlüsselungsschlüssel und passendem `WERKBANK_MASTER_KEY` ausführen. Nur Archive aus verifizierter Quelle verwenden. Das Ziel muss neu sein. Bei fehlendem oder falschem Tresorschlüssel bricht `--require-key` für verschlüsselte Einträge vor Austausch ab. Repositorys, Worktrees, Schlüssel und Anbieterzugänge benötigen eigene Sicherungen. Nach einer echten Wiederherstellung Sitzungen und Tokens prüfen und gegebenenfalls widerrufen. Den Test monatlich und vor Upgrades wiederholen. Laufzeit, Alter der letzten verwendbaren Sicherung und Abweichungen protokollieren.

## Abnahme auf einem Testsystem

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm e2e
deploy/enterprise/check-backup.sh
docker build --target worker -t runlane:local-worker .
docker build -t runlane:local-enterprise-acceptance .
deploy/enterprise/check-worker.sh
RUNLANE_PRIOR_IMAGE="$OLD_IMAGE" deploy/enterprise/check-upgrade.sh
```

Der letzte Test benötigt das frühere lokale Docker-Image. Er sichert ein temporäres Volume mit 100 Karten und liest das Board nach dem Update mit zehn parallelen Clients. Nach einer weiteren Karte folgt ein harter Abbruch. Der Neustart muss 101 Karten liefern, die vorherige Version mit dem separaten Snapshot wieder genau 100. Der Test nutzt einen flüchtigen Testschlüssel. Im Betrieb den Schlüssel getrennt sichern. Die Warnregel RunlaneRunnerLost nutzt die Anzahl der innerhalb der letzten Stunde durch Runner-Verlust oder ungeklärte externe Wirkung abgebrochenen Aufträge. Sie greift auch bei einer leeren Warteschlange. Diese Stichprobe belegt keine zugesicherte Kapazität. Die [Release-Prüfung](../.github/workflows/alpha.yml) verifiziert einen Kandidaten auf main und erzeugt eine Software-Stückliste und signierte Herkunftsnachweise. Vor dem Verteilen jede Datei mit `gh attestation verify <datei> --repo porkus1990/runlane` prüfen. Für ältere Downloads gibt es diese Nachweise nicht.
