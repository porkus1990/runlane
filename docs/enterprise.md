# Alpha 2 im Team erproben

[English](en/enterprise.md) · [Plan und Abnahmekriterien](enterprise-plan.md) · [Sicherheitsmodell](sicherheit.md)

Die folgenden Funktionen gehören zum Quellstand für Alpha 2. Die Downloads von Alpha 1 enthalten sie noch nicht. Verwende Testdaten, ein vertrauenswürdiges Repository und eine Instanz je Vertrauensbereich. Ein unabhängiges Audit und die Abnahme beim Betreiber stehen aus.

## Stand und bekannte Grenzen

Stand 23.12.2026. Alpha 2 ist für einen **kontrollierten Pilot** gedacht: eine Instanz je Vertrauensbereich, Testdaten oder bewusst freigegebene Daten, Betrieb nach der [Betriebs-Checkliste](betriebs-checkliste.md). Es gibt **kein unabhängiges Audit** und keine Abnahme durch einen Betreiber; [Architektur](pruefung/architektur.md) und [Vorlage für das Abnahmeprotokoll](pruefung/abnahmeprotokoll-vorlage.md) helfen dabei. Die Funktionen stehen in den Abschnitten dieser Seite. Nicht oder nur teilweise umgesetzt beziehungsweise nicht geprüft ist:

- **Echte Dienste:** GitHub nur im Vorschau-Lauf (PR und Merge), Google, Gitea/Forgejo/GitLab, Cloud-Ausführung und Agent SDK nie mit echten Konten geprüft. Ein nächtlicher Workflow für echte Dienste ist vorbereitet, aber nur auf Wunsch des Maintainers aktiv; es liegen keine Ergebnisse vor. Siehe [Alpha-Status](alpha-status.md).
- **Ein Knoten:** SQLite, ein aktiver Server, keine Hochverfügbarkeit. Postgres ist nur als [Entscheidungsvorlage](entscheidungen/postgres.md) vorbereitet.
- **Plugins:** keine Container-Isolation; die `permissions` im Manifest werden angezeigt, aber **nicht erzwungen**. Aktiviere nur Plugins, denen du vertraust.
- **Anmeldung:** nur OIDC (kein SAML, kein SCIM, kein IdP-Logout). MFA erzwingt allein der Identitätsanbieter (`acr`, `max_age`); mit aktiver Passwortanmeldung ist MFA nicht verpflichtend. OIDC wurde nur gegen einen synthetischen Anbieter getestet, nicht gegen einen echten Unternehmens-IdP.
- **Sicherung:** Die automatische Sicherung des Servers ist **nicht verschlüsselt** (Rechte 0700/0600 im Volume). Verschlüsselung und Signatur leistet `deploy/enterprise/backup.sh`; ein Ziel außerhalb des Volumes setzt der Betreiber über `RUNLANE_BACKUP_POST_COMMAND`.
- **Anhänge:** Dateien an Karten sind auf erlaubte Typen, 10 MB je Datei und 20 je Karte begrenzt; eine Virenprüfung gibt es nicht (siehe [Anhänge](betrieb.md#anhänge)).
- **API:** `/api/v1` und ein OpenAPI-Vertrag mit Vertragstest bestehen; bei 210 von 256 Operationen beschreibt der Vertrag Anfrage oder Antwort aber nur als allgemeines Objekt (gezählt am 23.12.2026 aus `docs/api/openapi.json`). Die Oberfläche nutzt noch den veralteten Alias `/api`.
- **Oberfläche:** Barrierefreiheit wird mit einer eigenen Browser-Prüfung belegt, nicht mit einem Test mit Screenreader oder dem Werkzeug axe-core (Lizenz, E-08).
- **Upgrade von Alpha 1:** Bestehende Mitglieder haben danach keinen Projektzugriff. Die Systemdiagnose meldet ihre Anzahl (`members_without_access`), die Team-Einstellungen zeigen dem Besitzer ein Banner mit Zuordnungswerkzeug (`POST /api/team/migrate-access`), siehe [Aktualisieren](upgrade.md#mitglieder-ohne-projektzugriff-upgrade-von-alpha-1).
- **Release:** Der Release-Workflow (`release.yml`) wurde noch nicht in GitHub Actions ausgeführt, ein Docker-Test des Workflows steht aus ([Release](release.md)). Es gibt noch kein veröffentlichtes Image mit Signatur.
- **Kapazität:** Der [Lasttest](betrieb.md#lasttest) ist eine synthetische Messung ohne Kapazitätsaussage.
- **Windows:** der native Windows-Runner ist ungeprüft; Mehrmandantenbetrieb auf einer Instanz ist nicht vorgesehen.

## Wechsel von Alpha 1

1. Automatik pausieren. Offene Arbeiten aus den Worktrees sichern. Die genaue Version von Server und Runner dokumentieren. [Sicherung und Schlüssel](betrieb.md#sichern-und-wiederherstellen) getrennt aufbewahren.
2. Die neue Version auf einer Kopie starten. Die Migration ergänzt Identitäten, Mitgliedschaften und eine optionale Projektbindung für Tokens. Die erste Anmeldung nach dem Upgrade muss neu erfolgen. Vorhandene Mitglieder beginnen ohne Projektberechtigungen. Vorhandene Tokens bleiben global und müssen einzeln ersetzt werden.
3. Der eingebettete Runner ist jetzt standardmäßig aus. Ohne separaten Runner warten Aufträge. Den [separaten Runner](betrieb.md#server-und-agents-trennen) aktualisieren, ein projektbezogenes Token erstellen und einen Testlauf durchführen. Für eine isolierte Entwicklungsinstanz erlaubt `RUNLANE_EMBEDDED_RUNNER=1` den gemeinsamen Betrieb mit den Rechten des Servers.
4. Mitglieder und Rechte in **Einstellungen → Team und Projektzugriff** prüfen. Nach einem Test mit zwei Projekten alte Tokens widerrufen und die Automatik gezielt wieder starten.
5. Für einen Rückweg den neuen Dienst stoppen und den alten Stand aus dem vorherigen Snapshot mit dem dazugehörenden Schlüssel starten. Neuere Änderungen und externe Aktionen separat abgleichen.

Das Server-Image verwendet für npm-Pakete und Git-Plugins das mitgelieferte pnpm. Die Installation läuft ohne Installationsskripte in einem separaten Verzeichnis. Projektbezogene npm-Konfiguration und Git-Lockdateien werden dort nicht übernommen. Prüfe Plugins und ihre Abhängigkeiten vor dem Aktivieren. Die Docker-Images enthalten kein npm oder npx mehr. Baue erforderliche Werkzeuge in ein eigenes, geprüftes Runner-Image ein.

## Zugriff

| Rolle | Im zugewiesenen Projekt erlaubt |
|---|---|
| Betrachter | Projekt, Repository-Metadaten, Karten, Kommentare, Läufe, Ausgaben und Freigabevorschauen lesen |
| Entwicklung | Zusätzlich Karten bearbeiten, kommentieren, verschieben, Läufe starten, beantworten, wiederholen und abbrechen, Hinweise an arbeitende Läufe geben (auch „Jetzt umsteuern“, das unterbricht und fortsetzt; bei echten Ausführern erst nach Prüfung durch den Besitzer) |
| Prüfung | Lesen, kommentieren, Freigaben entscheiden und fortsetzen, Pull Requests prüfen und kommentieren |
| Projektleitung | Entwicklung und Prüfung sowie Spaltenverwaltung |
| Besitzer | Alle Projekte und die Instanz verwalten, Verbindungen und Ausführungsregeln ändern, Läufe unterbrechen, Pull Requests zusammenführen |

Alle Rollen mit Lesezugriff können sensible Projektdaten sehen. Prüfung und Projektleitung können auch externe Aktionen freigeben. Ein Vieraugenprinzip ist je Projekt zuschaltbar (siehe [Vieraugenprinzip](#vieraugenprinzip)); standardmäßig ist es aus. Unabhängig davon kann der Besitzer in den Projekteinstellungen eine unabhängige Freigabe für externe Agentenaktionen einschalten. Dann darf ein Benutzer, der den Auftrag oder einen Vorgänger der Versuchskette eingereiht hat, diese Freigabe nicht selbst erteilen. Die Option ist standardmäßig aus. Technische Auslöser lassen sich nicht immer einer Person zuordnen. Abnahme und Merge behalten eigene Besitzerrechte. Fehlende GitHub-Prüfungen blockieren Abnahme und Merge, solange der Besitzer sie nicht ausdrücklich zulässt. Die Rollen schließen einige globale Funktionen aus. Einzelne Bedienelemente können weiterhin sichtbar sein und beim Aufruf eine Ablehnung anzeigen. Der Server prüft die Berechtigungen bei jedem Zugriff.

Besitzer können Konten sperren und reaktivieren. Sperrung, Änderung und Entzug bestehender Rollen widerrufen alle Sitzungen der betroffenen Person. Unter **Konto** lassen sich eigene Sitzungen einsehen (Gerät als Browser/System-Kürzel, letzte Aktivität, gekürzte Netzadresse /24 bzw. /48; nie der volle User-Agent oder die volle IP), einzeln oder „alle anderen“ beenden (`GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`, `DELETE /api/auth/sessions`). Ohne Aktivität endet eine Sitzung nach `RUNLANE_SESSION_IDLE_MINUTES` (Standard 480, 5 bis 10080, `0` = aus); ihre Live-Verbindungen werden mit beendet. Die letzte Aktivität wird höchstens einmal je Minute gespeichert, die Frist kann daher bis zu eine Minute früher greifen. Sitzungen aus der Zeit vor diesem Feld zählen ab ihrer Anmeldung. `RUNLANE_SESSION_HOURS` gilt absolut ab Anmeldung, standardmäßig 12 Stunden, zulässig sind 1 bis 720. Eine Änderung der Anmelderichtlinie beendet vorhandene Sitzungen beim Start.

## Ausführungsgrenzen je Projekt

Projektleitung und Besitzer legen Obergrenzen fest (Projekt-Einstellungen, Abschnitt **Obergrenzen**; API `PUT /api/projects/:id/limits`, Audit `project.limits_updated`): höchste Kostengrenze und Laufzeit je Karte, erlaubte Ausführer, Modelle, Werkzeuge (Plugin-Tools) und Runner-Labels sowie ob Zeitpläne erlaubt sind. Entwicklung (auch projektgebundene Tokens mit `api:write`) darf diese Einstellungen einer Karte nur innerhalb der Grenzen ändern; sonst antwortet der Server mit 403 `board.limit_exceeded` und nennt das Feld (`error.details.field`). Das gilt beim Anlegen und Ändern von Karten, beim Ändern der Agent-Einstellungen und beim Setzen eines Zeitplans. Eine feste Runner-Kennung ist nur Leitung und Besitzer erlaubt, sobald Runner-Labels begrenzt sind. Ein fehlendes Feld bedeutet keine Grenze, Projekte ohne `limits` verhalten sich wie bisher. Bestehende Karten über der Grenze werden nicht umgeschrieben und bei Änderungen anderer Felder nicht beanstandet; beim Ausführen werden Kosten- und Laufzeitlimit auf die Obergrenze gekürzt. `PATCH /api/projects/:id` (nur Besitzer) lässt `limits` unverändert, wenn das Feld fehlt.

`POST /api/api-tokens` akzeptiert neben Name und Scopes die Felder `project_id`, `expires_at` und `confirm_global_write`. Ohne Projektbindung gilt ein Token instanzweit. Verwende für Maschinen getrennte Tokens mit genau dem benötigten Scope und kurzer Laufzeit. Projektgebundene Runner erhalten keine globalen Importaufträge. Die Projektbindung eines Tokens begrenzt dessen Reichweite. Ein globaler Runner kann weiterhin Aufträge aus allen Projekten erhalten. Bei einer erforderlichen Trennung alle globalen Tokens widerrufen, eingebettete und Cloud-Ausführung deaktivieren und getrennte Hosts verwenden.

### Token-Politik

- Jedes neue Token läuft ab. Ohne `expires_at` gilt der Standard von 90 Tagen; mehr als `RUNLANE_TOKEN_MAX_DAYS` (Standard 365, Bereich 1 bis 3650) lehnt der Server mit 400 ab. Liegt der Höchstwert unter 90, ist er zugleich der Standard.
- Tokens ohne Projektbindung (global) dürfen `api:read` und `runner` tragen. `api:write` und `mcp` ohne Projektbindung verlangt `confirm_global_write: true`, nur mit der Sitzung des Besitzers (nie per Token), und eine Laufzeit von höchstens 30 Tagen (ohne Angabe: 30 Tage). Sonst antwortet der Server mit 400.
- Je Token gilt ein Limit von `RUNLANE_TOKEN_RATE_PER_MINUTE` Anfragen pro Minute (Standard 600, `0` schaltet es ab). Darüber antwortet der Server mit 429 und `Retry-After`. Der Zähler liegt im Speicher des Serverprozesses und gilt je Prozess.
- Das Audit-Log hält beim Anlegen und Widerrufen Projektbindung, Rechte und Ablauf fest, nie den Token-Wert.
- Bestehende Tokens ohne Ablauf oder mit globalem Schreibrecht funktionieren weiter. Einstellungen (Runner) und die Systemdiagnose kennzeichnen sie als „unbefristet“ bzw. „global mit Schreibrecht“; 14 Tage vor Ablauf erscheint eine Warnung. Ersetze solche Tokens durch befristete, projektgebundene.

### Rechte in der Oberfläche

Die Oberfläche liest die Rechte je Projekt an einer Stelle (`useProjectPermissions`). Liefert eine Antwort das Feld `permissions` nicht oder unvollständig, gilt „nichts erlaubt“; solange das Board lädt, werden keine Aktionen angezeigt. Antworten für Board und Lauf enthalten `permissions` jetzt immer (`edit`, `manage`, `review`, `admin`; `admin` nur für unbeschränkte Zugänge wie den Besitzer). Antwortet der Server auf eine Projektanfrage mit 403, entfernt die Oberfläche die zwischengespeicherten Daten dieses Projekts, lädt die Benutzerabfrage neu (Gültigkeit 30 Sekunden), zeigt den Hinweis „Zugriff entzogen“ und wechselt zur Übersicht.

### Team-Verwaltung in der Oberfläche

Unter „Einstellungen“ verwaltet der Besitzer Mitglieder. Jede folgenreiche Aktion fragt in einem Dialog nach, nicht im Browser-Fenster: Eine Rolle zu wählen ändert nur den Entwurf, erst „Rolle ändern“ und die Bestätigung speichern (die Sitzungen des Mitglieds enden). Sperren und Reaktivieren werden bestätigt. „Entfernen …“ bietet zwei Wege: **Entfernen** führt den Verlauf (Kommentare, Zuweisungen, Einträge) auf „Gelöschter Nutzer“ zusammen und verlangt die E-Mail-Adresse zur Bestätigung; **Anonymisieren** behält den Verlauf unter einem Pseudonym. „Daten exportieren“ lädt `runlane-export-<id>.json` (ohne E-Mail im Dateinamen). Der letzte Besitzer lässt sich nicht entfernen (`auth.last_owner`), damit sich niemand aussperrt. Fehler erscheinen an der Zeile des betroffenen Mitglieds, Abzeichen „Gesperrt“ und „Pflichtwechsel“ zeigen den Zustand als Text.

## Schutz vor Fehlversuchen beim Anmelden

Fehlversuche werden je Konto und je Client-Adresse in der Datenbank gezählt, nicht im Speicher; ein Neustart setzt die Zähler nicht zurück. Nach mehreren Fehlversuchen im Zeitfenster antwortet der Server mit `429` und `retry-after`; die Wartezeit wächst bis höchstens 15 Minuten. Konten werden nie dauerhaft gesperrt, ein erfolgreicher Login setzt nur den Zähler des Kontos zurück. Unbekannte und bekannte E-Mail-Adressen werden gleich behandelt. Gespeichert werden nur Schlüssel-Hashes, weder E-Mail-Adresse noch IP. `auth.login_failed` im Audit-Log enthält nur die ersten 12 Hexzeichen eines solchen Hashes. Hinter einem Reverse-Proxy muss `RUNLANE_TRUST_PROXY` gesetzt sein, sonst warnt der Server einmalig im Log (siehe [Betrieb](betrieb.md)). Die Datenbank-Migration legt die Tabelle `login_attempts` an.

## Passwörter

- Regeln (serverseitig): 12 bis 256 Zeichen, nicht in der eingebauten Liste häufiger Passwörter (auch nicht mit angehängten Ziffern oder Symbolen), nicht gleich der E-Mail-Adresse. Sie gelten bei der Einrichtung, beim Anlegen eines Mitglieds, beim Ändern und beim Zurücksetzen.
- Ändern: unter **Konto** das aktuelle und ein neues Passwort eingeben (`POST /api/auth/password`). Danach enden alle anderen Sitzungen des Kontos; die aktuelle bleibt. Falsche Eingaben des aktuellen Passworts werden begrenzt.
- Vergibt der Besitzer beim Anlegen ein Passwort, ist es nur vorläufig: Das Mitglied muss es beim ersten Login ändern. Bis dahin lässt der Server für dieses Konto nur Passwortwechsel, Abmelden und `GET /api/auth/me` zu.
- Zurücksetzen: Besitzer erzeugen unter **Team und Projektzugriff** einen Reset-Link für ein Mitglied (`POST /api/team/:id/reset-link`). Der Link gilt eine Stunde und genau einmal, steht nur im Moment der Erzeugung zur Verfügung und wird dem Mitglied persönlich übergeben. Ein neuer Link ersetzt den alten. Der Server speichert nur den Hash. Das Einlösen (`POST /api/auth/reset`) beendet alle Sitzungen des Kontos und hebt die Pflicht zum Wechsel auf. Ungültige, abgelaufene und benutzte Links erhalten dieselbe Antwort.
- Das Audit-Log enthält `auth.password_changed`, `auth.password_reset_issued` und `auth.password_reset_used`, nie Passwörter oder Tokens. Mitglieder mit Firmenanmeldung brauchen kein Passwort; für sie gibt es keinen Reset-Link.

Besitzer können API-Tokens ohne Runner-Scope mit `POST /api/api-tokens/<id>/rotate` austauschen. Die Änderung übernimmt Projekt, Berechtigungen und Ablaufdatum, beendet alte Verbindungen und gibt den neuen Schlüssel einmalig aus. Runner-Zugänge werden über die dafür vorgesehene Gerätekopplung erneuert.

## Firmenanmeldung

Registriere einen vertraulichen OIDC-Client mit Authorization Code, PKCE S256, Client Secret Basic und Callback `https://<domain>/api/auth/oidc/callback`. Ein vorhandenes Besitzerkonto wird über das explizite Subjekt des Anbieters zugeordnet. Prüfe vorab, dass dieses Konto mit dem korrekten Besitzer eingerichtet wurde.

| Variable | Wert |
|---|---|
| `RUNLANE_PUBLIC_URL` | Öffentliche HTTPS-Origin ohne Pfad |
| `RUNLANE_OIDC_ISSUER` | Exakte HTTPS-Issuer-URL mit Discovery |
| `RUNLANE_OIDC_CLIENT_ID`, `RUNLANE_OIDC_CLIENT_SECRET` | Client-Zugang aus dem Secret-Store |
| `RUNLANE_OIDC_OWNER_SUB` | Exakter stabiler `sub` des Besitzers für diesen Client |
| `RUNLANE_OIDC_ACR_VALUES` | Optional, kommagetrennte Menge erlaubter `acr`-Werte (z. B. `mfa,hardware`); die Antwort des Anbieters muss einer davon sein, die Menge wird auch als `acr_values` angefragt |
| `RUNLANE_OIDC_MFA_ACR` | Vom Anbieter bestätigter MFA-Wert des `acr`-Claims. Pflicht bei `RUNLANE_OIDC_REQUIRED=1`. Wird zur Menge aus `ACR_VALUES` hinzugefügt. |
| `RUNLANE_OIDC_MFA_MAX_AGE_SECONDS` | Höchstalter der bestätigten Anmeldung bei gesetztem MFA-ACR, standardmäßig 900 Sekunden |
| `RUNLANE_OIDC_MAX_AGE` | Optional, Sekunden (1 bis 31536000). Fordert `max_age` an; der ID-Token muss `auth_time` enthalten und höchstens so alt sein (60 Sekunden Uhrabweichung erlaubt), sonst wird die Anmeldung abgelehnt |
| `RUNLANE_OIDC_REQUIRED` | Zunächst `0`, nach bestandenem Login-Test `1` für ausschließlich OIDC mit MFA |

Der Server prüft die signierte Identität, State, Nonce und die Zuordnung von Issuer und Subjekt. Offene Anmeldungen (State, Nonce, PKCE, Bindung an den Browser) liegen in der Datenbank statt im Speicher: Ein Neustart zwischen Start und Rückkehr bricht sie nicht ab. Jede gilt fünf Minuten und genau einmal; je Client-Adresse sind 20 offene Anmeldungen erlaubt (insgesamt 5000, ältere werden zuerst verworfen), eine Adresse kann also keine anderen blockieren. Hinter einem Proxy `RUNLANE_TRUST_PROXY` setzen, damit die Grenze je Client gilt. Die erste erfolgreiche Anmeldung des Besitzers speichert sein Subjekt; bis dahin zeigt die Systemdiagnose den Hinweis `oidc_owner_unbound` (Tippfehler in `OIDC_OWNER_SUB`, falscher Anbieter), ohne die Anmeldung zu blockieren. Mitglieder beim Besitzer mit ihrem eigenen Subjekt anlegen. Es gibt keine automatische Zuordnung nach E-Mail. MFA muss der Betreiber beim Identitätsanbieter erzwingen und den zugesicherten ACR-Wert testen. Solange Passwortanmeldung möglich ist, ist MFA nicht verpflichtend. Bei gesetztem MFA-ACR prüft Runlane außerdem `auth_time` und beendet die Sitzung spätestens nach Ablauf des konfigurierten Alters. Der Besitzer kann die Anmeldung mit MFA im optionalen Modus testen und anschließend den Pflichtmodus aktivieren. Bei einer Störung im Pflichtmodus stellt der Betreiber die geprüfte OIDC-Konfiguration wieder her und dokumentiert die Maßnahme. Lokale Abmeldung beendet die Runlane-Sitzung. Bei externem Offboarding das Konto auch hier sperren. SAML, SCIM, IdP-Logout und automatische Verzeichnissynchronisierung sind offen.

### Google-Verbindung

Der Zustand der Google-Anmeldung (State, PKCE-Verifier, Sitzung) liegt ebenfalls in der Datenbank (Fünf-Minuten-Frist, einmalig, an die Sitzung gebunden). Ein Neustart zwischen „Verbinden“ und Rückkehr ist unkritisch. Wird der Zugriff bei Google widerrufen, schlägt die nächste Nutzung mit dem Fehler `google.invalid_grant` fehl (Verbindung zeigt „Fehler“, „Prüfen“ meldet `invalid_token`); neu verbinden löst das. Wenn Google weniger Berechtigungen gewährt als die aktiven Plugins brauchen, endet die Rückkehr mit `missing_scopes`; ein weiterer Klick auf „Verbinden“ fragt alle benötigten Berechtigungen erneut an.

## Einmal-Runner

`docker build --target worker -t runlane-worker .` erzeugt ein Basisimage mit Git, Node und Runner. Für echte Aufträge eine geprüfte Agent-CLI und kurzlebige Anmeldedaten bereitstellen. Keine Anmeldedaten ins Image einbauen. Nur für Aufgaben verwenden, deren Ergebnis vor dem Ende außerhalb des Workers gesichert wird. Lokale Branches, ungesicherte Änderungen und Agentensitzungen gehen beim Beenden verloren.

Das Token stellt der Server pro Lauf aus: `POST /api/runners/worker-tokens` mit `run_id` (an genau diesen Lauf und sein Projekt gebunden) oder `project_id` (an das Projekt). Berechtigt sind der Besitzer und projektgebundene Tokens mit Schreibrecht für das eigene Projekt; der Lauf muss `queued` sein. Der Klartext (`rlw_…`, vor der Umbenennung `wbw_…`) wird einmal zurückgegeben, gespeichert wird nur der Hash. Das Token gilt `RUNLANE_WORKER_TOKEN_TTL_MINUTES` Minuten (Standard 30, Bereich 5 bis 240), bei gebundenem Lauf höchstens `max_runtime_min` des Laufs plus 5 Minuten. Es endet mit der ersten bestätigten Abschlussmeldung des Laufs oder beim Ablauf; danach wird es abgelehnt. Ein Worker bekommt nur Aufträge seines Projekts, mit `run_id` nur diesen einen Lauf, und Git-Token und Schlüssel nur dafür. Läuft das Token mitten im Lauf ab, bleibt die Verbindung bis zum Ende des Laufs bestehen (kein `runner_lost`); die Ablaufprüfung gilt beim Verbindungsaufbau und für neue Zuteilungen. Der Worker meldet sich mit dem Kennzeichen `worker`; ein Runner-Token ohne Projektbindung (oder ohne Einmal-Kennzeichen) wird dafür abgelehnt. Solche globalen Runner-Tokens bleiben für Dauer-Runner gültig und stehen in der Systemdiagnose (`tokens_global_runner`).

Eine zweite Verbindung mit demselben Token wird mit `runner.token_in_use` abgewiesen, statt die erste zu ersetzen. Nur wenn die erste seit rund 45 Sekunden keine Nachricht mehr gesendet hat (Wiederverbindung nach Netzwechsel), übernimmt die neue; die Läufe der alten Verbindung gelten dann nicht als verloren, die Fencing-Epoche bleibt maßgeblich.

Das Skript [worker.sh](../deploy/enterprise/worker.sh) liest das Token aus einer Datei (`RUNLANE_WORKER_TOKEN_FILE`, Rechte 0600 oder 0400, keine Verknüpfung, nicht leer), bindet sie schreibgeschützt als Secret in den Container ein und beendet sich ohne gültige Datei. Das Token steht nie in der Prozessliste oder in `docker run -e`. Die Datei muss dem Benutzer mit der UID 1000 gehören (`chown 1000`), sonst bricht das Skript mit einem Hinweis ab. Der Container ist schreibgeschützt, ohne Host-Verzeichnisse und ohne Docker-Socket, ohne Capabilities (`--cap-drop ALL`, `no-new-privileges`, nie `--privileged`), mit temporären Dateisystemen, Prozess-, Datei- (`nofile`), CPU- und Speicherlimit. Er endet nach der ersten bestätigten Abschlussmeldung. Das Image muss lokal vorhanden und per SHA-256-Digest festgelegt sein (es wird nie nachgeladen), das Netz ein eigenes Bridge-Netz. Als Zweitnamen gelten `RUNLANE_WORKER_MEMORY_MIB`, `RUNLANE_WORKER_DISK_MIB` und `RUNLANE_WORKER_RUNTIME_SECONDS`; `RUNLANE_WORKER_PIDS` begrenzt die Prozesse (Standard 256).

```sh
export RUNLANE_NETWORK=runlane-workers
export RUNLANE_WORKER_IMAGE="$(docker image inspect --format '{{.Id}}' runlane-worker)"
export RUNLANE_SERVER=https://board.example.org
export RUNLANE_WORKER_TOKEN_FILE=/run/secrets/runner-token   # Antwort des Servers, Rechte 0600
export RUNLANE_WORKER_PROXY=http://runlane-worker-proxy:3128 # Allowlist-Proxy, siehe unten
export RUNLANE_WORKER_RUN_ID=<Lauf-ID>                       # nur für Name und Label
deploy/enterprise/worker.sh
```

### Netzzugang (Egress)

Ein eigenes Docker-Netz allein erlaubt üblicherweise Internetzugang, und ein Agent im Worker kann damit Daten an beliebige Ziele senden. Deshalb gilt für `worker.sh`:

- Bei einem HTTPS-Server bricht das Skript ab (Exit 2), wenn das Netz nicht `--internal` ist **und** kein Proxy (`RUNLANE_WORKER_PROXY`) gesetzt ist. Wer den Zugang an anderer Stelle begrenzt (Firewall, Host-Regeln), setzt `RUNLANE_WORKER_ALLOW_OPEN_EGRESS=1`; das Skript warnt dann bei jedem Start. Mit Proxy, aber ohne `--internal`-Netz warnt es, weil der Proxy nur das einschränkt, was ihn benutzt.
- Unverschlüsseltes HTTP ist auf ein internes Docker-Netz für lokale Tests beschränkt.
- Der Proxy wird als `HTTPS_PROXY`, `HTTP_PROXY` und `NO_PROXY` (Kleinschreibung ebenfalls) in den Worker gereicht, nur als Name über `--env NAME`, nicht als Argument. Zugangsdaten in der URL (`user:pass@`) lehnt das Skript ab; den Proxy stattdessen über das Netz absichern.

Als Beispiel liefert das Repository [docker-compose.worker-egress.yml](../deploy/enterprise/docker-compose.worker-egress.yml): ein `--internal`-Netz für die Worker und ein Squid-Proxy (Image `ubuntu/squid`, per Digest festgelegt, schreibgeschützt, ohne Capabilities), der nur HTTPS-Tunnel (`CONNECT` auf Port 443) zu den Hosts aus einer Allowlist zulässt. Kein Cache, kein TLS-Aufbrechen: der Proxy sieht nur den Zielnamen. Die Vorlage [allowlist.example.txt](../deploy/enterprise/worker-egress/allowlist.example.txt) enthält die in der Anbieter-Dokumentation genannten Hosts für Claude Code (`api.anthropic.com`; `platform.claude.com` und `claude.ai` nur bei Anmeldung per Konto statt API-Schlüssel), `github.com`, `api.github.com` und `registry.npmjs.org`; eigene Git- und Registry-Hosts ergänzt der Betreiber.

```sh
cp deploy/enterprise/worker-egress/allowlist.example.txt deploy/enterprise/worker-egress/allowlist.txt   # anpassen
docker compose -f deploy/enterprise/docker-compose.worker-egress.yml up -d
docker network connect --alias board runlane-workers <Server-Container>   # Server im Worker-Netz erreichbar machen
```

Die Verbindung des Workers zum Runlane-Server geht direkt (WebSocket, die Proxy-Variablen gelten dafür nicht; der Serverhost steht in `NO_PROXY`). Der Server oder sein Reverse-Proxy muss deshalb im internen Netz erreichbar sein. Git und die Agent-CLI nutzen den Proxy. Eine CLI ohne Proxy-Unterstützung scheitert im internen Netz, statt am Proxy vorbei zu senden. Der Beispiel-Proxy ist ein Ausgangspunkt: Allowlist klein halten, Zugriffsprotokoll (`docker logs`) auswerten, Image regelmäßig aktualisieren.

Der Einmal-Container ist für vertrauenswürdige Projekte vorgesehen. Für fremden Code verlangt das Projektprofil `isolated` eine separate kurzlebige VM und sperrt bis zu deren Verfügbarkeit den Start.

### Lebensdauer und Aufräumen

- Der Container heißt `runlane-worker-<Lauf-ID oder Zufall>` und trägt die Labels `runlane.worker=1` und `runlane.run=<Lauf-ID>` (`RUNLANE_WORKER_RUN_ID`).
- Um `docker run` liegt ein Wall-Clock-Limit (`RUNLANE_WORKER_MAX_MINUTES`, Standard 65 = Standard-`max_runtime_min` 60 plus 5). Danach endet das Skript mit Exit 124, und der Container wird entfernt. Bei höherem `max_runtime_min` den Wert entsprechend erhöhen.
- Bei SIGTERM, SIGINT oder SIGHUP des Skripts entfernt es den Container (`docker rm -f`). Bei SIGKILL des Skripts läuft keine Aufräumroutine; dafür gibt es [worker-reap.sh](../deploy/enterprise/worker-reap.sh): Es entfernt alle Container mit Label `runlane.worker=1`, die älter als das Limit plus 5 Minuten sind (`--dry-run` zeigt sie nur an). Per Cron oder systemd-Timer alle paar Minuten ausführen.
- Protokolle: `json-file` mit 10 MiB und 3 Dateien je Container. `--stop-timeout` (Standard 30 s) gibt dem Runner Zeit zum Beenden.
- Speicher: `/work` und `/tmp` sind tmpfs und zählen gegen das Speicherlimit des Containers. Der Standard (`RUNLANE_WORKER_MEMORY_MB`) ist deshalb tmpfs-Größe + 256 MiB (`/tmp`) + 1024 MiB für Prozesse (Standard 2304 MiB bei 1024 MiB `/work`). Ein Wert, der unter tmpfs + `/tmp` + 256 MiB liegt, wird abgelehnt, damit der Speicher nicht vor dem Platz erschöpft ist. Große Repositories und Abhängigkeiten brauchen mehr `RUNLANE_WORKER_TMPFS_MB`.

### Anmeldedaten des Agenten

Das Basisimage enthält keine Agent-CLI. Das [Beispiel-Image](../deploy/enterprise/Dockerfile.worker-agent.example) installiert Claude Code zur Bauzeit aus dem npm-Paket des Anbieters (exakte Version per `--build-arg CLAUDE_CODE_VERSION`, Quelle: [Anbieter-Dokumentation](https://code.claude.com/docs/en/setup#install-with-npm)); das Repository liefert keine Binärdateien aus, die Nutzungsbedingungen des Anbieters gelten für den Betreiber. Anmeldedaten gehören nie ins Image und nie in `-e`: `RUNLANE_WORKER_AGENT_AUTH_FILE` zeigt auf eine Datei mit Rechten 0600 oder 0400 (z. B. die `.credentials.json` einer Anmeldung), die schreibgeschützt nach `/run/secrets/runlane_agent_auth` eingebunden wird. Der Einstiegspunkt des Beispiel-Images kopiert sie in das tmpfs-Home des Agenten (damit er eine Anmeldung erneuern kann); mit dem Container verschwindet die Kopie. API-Schlüssel, die der Server aus dem Tresor an den Lauf gibt, brauchen diese Datei nicht. Kurzlebige Anmeldedaten verwenden und je Worker eine eigene Datei bereitstellen. Keine fremden Kundenprojekte auf demselben Runner betreiben.

### Reichweite von Schlüsseln

Anthropic- und OpenAI-Schlüssel sowie Git-Token liegen im Tresor und gehen nur an Runner, die dafür freigegeben sind. Einstellungen > Verbindungen > „Reichweite für Läufe“ (`config.use_for_runs` der Verbindung, ohne Migration):

- *Standard* (Feld fehlt): wie bisher. Der Anthropic-Schlüssel geht nur an den eingebauten Runner, der OpenAI-Schlüssel an keinen, Git-Token an den Runner des Laufs.
- *Nur für diese Projekte* (`projects` mit `run_projects`, höchstens 100 Projekt-IDs): Der Schlüssel geht nur bei Läufen dieser Projekte und nur an den eingebauten Runner oder an einen Runner, dessen Token an genau dieses Projekt gebunden ist (dauerhaft projektgebunden oder Einmal-Worker). Ein Runner-Token ohne Projektbindung bekommt nichts; Cloud-Läufe auch nicht. Das ist die empfohlene Einstellung für Dauer-Runner.
- *Alle Runner* (`all`): bewusste Freigabe an jeden Runner, auch ohne Projektbindung. Die Oberfläche warnt, die Systemdiagnose meldet `secrets_all_runners`, solange eine Verbindung so eingestellt ist.
- *Für keine Läufe* (`none`).

Pro Lauf gehört nur das nötige Geheimnis in die Zuteilung: der Schlüssel des Ausführers (Claude: Anthropic, Codex: OpenAI) und das Git-Token der Verbindung des Repositories des Projekts. Jede Herausgabe schreibt `run.secret_released` ins Audit-Log (Lauf-ID als Ziel, `connection_id`, `runner_id`, nie ein Wert; höchstens einmal je Lauf und Verbindung). Eine Änderung nur der Reichweite macht die letzte Prüfung der Verbindung nicht ungültig.

## Keine Doppelausführung bei Netztrennung

Jede Zuteilung eines Laufs an einen Runner trägt eine Epoche (`runs.epoch`), die bei jeder Zuteilung und beim Aufgeben als `runner_lost` steigt. Der Runner sendet sie mit jedem Bericht zurück. Der Server verwirft Berichte mit veralteter Epoche (kein Transkript, kein Status, keine Kosten), antwortet mit `stale_epoch` (Runner ohne Epochenunterstützung mit `cancel`) und schreibt einen Audit-Eintrag `run.report_fenced` nur mit IDs. Ein Runner, der den Server länger als `RUNLANE_RUNNER_SELF_FENCE_SECONDS` (Standard 120 s) nicht erreicht, beendet seine Agenten selbst. Branch und Worktree bleiben lokal erhalten; der Runner meldet das Ende (`self_fenced`) nach dem Wiederverbinden, der Server nimmt es nur zur Kenntnis. Den Wert nicht unter das Lease-Fenster des Servers (90 s) senken. Verworfene Berichte und Selbstabschaltungen stehen im Audit-Log bzw. im Runner-Log. Runner vor dem Server aktualisieren, siehe [Aktualisieren](upgrade.md#runner-vor-server-aktualisieren).

## Kosten- und Umfangsgrenzen

Der Server prüft bei jedem Nutzungsbericht eines laufenden Laufs das Kostenlimit des Laufs, das Token- und Schrittlimit sowie das Tagesbudget der Instanz und des Projekts. Wird eine Grenze überschritten, endet der Lauf als `failed` mit dem Grund `budget_exceeded` (Kosten, auch Tages- und Projektbudget), `tokens_exceeded` oder `turns_exceeded`, die Karte erhält das Ereignis und den Kommentar zum fehlgeschlagenen Lauf, der Runner bekommt `cancel`, und die bestehende Benachrichtigung „fehlgeschlagen“ geht hinaus. Das Protokoll des Laufs nennt Grenze und Wert.

* **Tagesbudget der Instanz** (`Einstellungen → Automatik`, wie bisher) wirkt jetzt auch auf laufende Läufe, nicht nur beim Start. Ein Lauf wird gestoppt, sobald die heutigen Kosten das Budget übersteigen.
* **Tagesbudget des Projekts**: `defaults.daily_budget_usd` in den Projekteinstellungen (Besitzer, API `PATCH /api/projects/:id`). Standard: nicht gesetzt, keine Grenze. Ist es verbraucht, startet das Projekt keine neuen Läufe mehr; andere Projekte laufen weiter.
* **Obergrenzen je Lauf**: `max_cost_usd`, `max_turns`, `max_tokens` als Projektstandard (`defaults`) und `max_turns_per_run`/`max_tokens_per_run` als Instanzgrenze (`PATCH /api/automation`). Eine Karte (`agent_config`) darf nur innerhalb dieser Grenzen bleiben; höhere Werte werden auf die Obergrenze gekürzt. Ohne Angabe gilt keine Grenze für Token und Schritte, für die Kosten weiter 5 USD je Lauf. Token zählen als Eingabe plus Ausgabe ohne Cache-Token.
* **Schritte** meldet derzeit nur Claude Code (`num_turns` der Ergebnismeldung, je Aufruf). Die CLI hat in `claude --help` (Version 2.1.351) kein Schrittlimit, deshalb erzwingt es der Server über die gemeldeten Daten; `--max-budget-usd` gilt weiter zusätzlich im Lauf. Meldet ein Ausführer nur am Ende der Sitzung (Claude Code headless), greift die Prüfung zu diesem Zeitpunkt und die CLI-Grenze davor.
* **Zeitlimit**: Der Runner beendet einen Lauf nach `max_runtime_min` (Standard 60 Minuten) selbst. Zusätzlich beendet der Server einen Lauf, der zwei Minuten später noch arbeitet, als `timed_out` und sendet `cancel`. Das gilt für jeden Ausführer, auch den Terminalmodus (herdr, tmux, Web-Terminal). Läufe, die auf eine Antwort oder Freigabe warten, sind ausgenommen.
* **CLIs ohne Kostenmeldung** (Codex, Gemini): Kosten-, Token- und Schrittlimit greifen dort nicht, nur das Zeitlimit. Der Lauf sagt das im Protokoll. Der Terminalmodus von Claude Code misst ebenfalls keine Kosten.
* Bestehende Installationen ohne diese Felder verhalten sich wie zuvor. Es gibt keine Datenbankmigration und keine neue Umgebungsvariable. Runner vor dem Server aktualisieren (neue optionale Felder im Auftrag).

## Betrieb, Datenflüsse und Aufbewahrung

* Der Server speichert Board, Nutzer, Laufprotokolle, Anhänge, Plugins und verschlüsselte Verbindungsdaten. Der Runner verarbeitet Auftrag, Repository und benötigte Zugangsdaten. Die konfigurierten Anbieter erhalten je nach Lauf Quelltexte, Prompts und Ergebnisse. PRs, Kommentare, Benachrichtigungen, Webzugriffe und Plugin-Aktionen können weitere Daten nach außen senden.
* Vor dem Pilot Datenklassen, zulässige Anbieter, Regionen, Löschfristen, Verantwortliche und Exportziele dokumentieren. Produktivgeheimnisse und personenbezogene Inhalte aus Testdaten entfernen. Für die Löschung auch Git-Historie, Anbieterdaten, externe Exporte und Sicherungen berücksichtigen.
* `RUNLANE_METRICS_TOKEN` mit mindestens 32 zufälligen Zeichen aktiviert `GET /metrics` mit eigenem Bearer-Token. Nur über das interne Monitoring-Netz und TLS abrufen. [Prometheus-Regeln](../deploy/enterprise/alerts.yml) für den Job `runlane` einbinden. Alarmempfänger und Zustellung separat testen.
* Der Besitzer kann `GET /api/audit-log/export?limit=500` abrufen und mit `after=<next>` bis zum Ende fortsetzen. Für laufende Übertragung Seiten überlappend lesen und nach ID deduplizieren. Den Export extern schreibgeschützt aufbewahren. Die lokale Datenbank ist änderbar.
* `RUNLANE_AUDIT_RETENTION_DAYS` löscht nach dem Start und täglich ältere Audit-Ereignisse. Standardmäßig bleibt die Bereinigung aus. Vor Aktivierung Export und Frist bestätigen. Weitere Fristen (Laufereignisse, Karten-Verlauf, beendete Läufe), Probelauf und Export vor dem Löschen: [Aufbewahrung](betrieb.md#aufbewahrung). Einzelne Personen und Projekte löschen: [Datenfluss und Löschwege](datenfluss.md), API [Team und Projektlöschung](api/team.md).

## Audit-Log lesen

* `GET /api/audit-log` (nur Besitzer, Sitzung) liefert neueste zuerst Seiten mit `limit` (Standard 50, höchstens 200) und `cursor`; `next_cursor` ist `null` am Ende. Filter: `actor` (exakt, z. B. `user:<id>`, `token:<id>`), `action` (Präfix, z. B. `token.`), `from` (inklusive) und `to` (exklusive) als ISO-Zeit. Ungültige Eingaben ergeben 400. Details sind wie im Export geschwärzt. Der Export `/api/audit-log/export` bleibt der Weg für die vollständige, externe Ablage.
* `token.used` entsteht bei der ersten Nutzung eines API-Tokens je Stunde und Prozess (Token-ID, Projektbindung, Methode, Route ohne Query; nie der Token-Wert). Nach einem Neustart wird die nächste Nutzung wieder protokolliert.
* Befehle der Projekt-Standards (`test_command`, `setup_command`) sehen nur Besitzer und Projektleitung sowie Tokens ohne Projektbindung. Für alle anderen fehlen die Felder in API-Antworten und Live-Ereignissen; ein Speichern ohne sie ändert die gespeicherten Befehle nicht.

## Externe Sicherung und Wiederanlauf

Für eine Quellinstallation unter Linux mit Git, Node, GnuPG und GNU tar den absoluten Datenpfad über `RUNLANE_DATA` setzen. Das Ziel `RUNLANE_ARCHIVE` muss auf einem getrennten Dateisystem liegen. Nur den überprüften öffentlichen Schlüssel auf dem Server importieren und den Fingerabdruck als `RUNLANE_RECIPIENT` setzen. Das Archiv wird zusätzlich mit einem eigenen Signaturschlüssel signiert: Fingerabdruck als `RUNLANE_SIGNING_KEY` setzen (privater Signaturschlüssel im Schlüsselbund des Backup-Benutzers, getrennt vom Entschlüsselungsschlüssel); die abgetrennte Signatur liegt als `<Archiv>.sig` daneben. Der Backup-Job benötigt ein privates temporäres Verzeichnis mit genügend Platz für den unverschlüsselten Snapshot. In Docker die Sicherung aus dem Volume über einen getrennten Backup-Prozess abholen. Die Skripte setzen einen lokalen Zugriff auf die Daten voraus.

```sh
deploy/enterprise/backup.sh
deploy/enterprise/restore-check.sh "$ARCHIVE" "$NEW_DIRECTORY"
```

Den ersten Aufruf extern planen und den zweiten auf einem isolierten Wiederherstellungshost mit privatem Entschlüsselungsschlüssel, dem öffentlichen Signaturschlüssel und `RUNLANE_VERIFY_KEY` (erwarteter Fingerabdruck des Signierers; vor dem Entschlüsseln wird `<Archiv>.sig` geprüft, ein verändertes, unsigniertes oder von anderer Hand signiertes Archiv bricht ab) und passendem `RUNLANE_MASTER_KEY` ausführen. Nur Archive aus verifizierter Quelle verwenden. Das Ziel muss neu sein. Bei fehlendem oder falschem Tresorschlüssel bricht `--require-key` für verschlüsselte Einträge vor Austausch ab. Repositorys, Worktrees, Schlüssel und Anbieterzugänge benötigen eigene Sicherungen. Nach einer echten Wiederherstellung Sitzungen und Tokens prüfen und gegebenenfalls widerrufen. Den Test monatlich und vor Upgrades wiederholen. Laufzeit, Alter der letzten verwendbaren Sicherung und Abweichungen protokollieren.

## Abnahme auf einem Testsystem

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm e2e
deploy/enterprise/check-backup.sh
docker build --target worker -t runlane:local-worker .
docker build -t runlane:local-enterprise-acceptance .
deploy/enterprise/check-worker.sh   # Token-Ablauf plus Betriebsprofil: Netzregeln, Labels, Limits, Zeitlimit, Signal, Reaper
RUNLANE_PRIOR_IMAGE="$OLD_IMAGE" deploy/enterprise/check-upgrade.sh
```

Der letzte Test benötigt das frühere lokale Docker-Image. Er sichert ein temporäres Volume mit 100 Karten und liest das Board nach dem Update mit zehn parallelen Clients. Nach einer weiteren Karte folgt ein harter Abbruch. Der Neustart muss 101 Karten liefern, die vorherige Version mit dem separaten Snapshot wieder genau 100. Der Test nutzt einen flüchtigen Testschlüssel. Im Betrieb den Schlüssel getrennt sichern. Die Warnregel RunlaneRunnerLost nutzt die Anzahl der innerhalb der letzten Stunde durch Runner-Verlust oder ungeklärte externe Wirkung abgebrochenen Aufträge. Sie greift auch bei einer leeren Warteschlange. Diese Stichprobe belegt keine zugesicherte Kapazität. Die [Release-Prüfung](../.github/workflows/alpha.yml) verifiziert einen Kandidaten auf main und erzeugt eine Software-Stückliste und signierte Herkunftsnachweise. Vor dem Verteilen jede Datei mit `gh attestation verify <datei> --repo porkus1990/runlane` prüfen. Für ältere Downloads gibt es diese Nachweise nicht.

## GitHub-Abgleich und Webhooks

Lesende Anfragen an GitHub werden bei 5xx-Antworten und Netzfehlern bis zu dreimal mit wachsendem Abstand wiederholt, Schreibaufrufe nie. Meldet GitHub ein Limit, wartet der Server höchstens 60 Sekunden; eine längere Wartezeit pausiert den Issue-Abgleich bis zum gemeldeten Zeitpunkt (sichtbar im Dialog „Issues“ und als Hinweis in der Diagnose) und setzt danach selbst fort. Der Issue-Abgleich fragt nur Änderungen seit dem letzten Lauf ab (`since`, bedingte Anfragen mit `ETag`); ein Vollabgleich läuft mindestens täglich, damit gelöschte oder verschobene Issues auffallen. Listen über 2000 Einträge werden nie still gekürzt: Der Hinweis nennt die Anzahl, der nächste Lauf macht an der Stelle weiter. Webhooks von GitHub mit bereits gesehener `X-GitHub-Delivery`-Kennung (24 Stunden, höchstens 1000 Einträge, im Speicher) werden quittiert, lösen aber nichts aus; je Verbindung läuft höchstens ein durch Webhook ausgelöster Abgleich pro 10 Sekunden, weitere werden zusammengefasst.

## Vieraugenprinzip

Leitung und Besitzer können in den Projekt-Einstellungen unter „Obergrenzen“ das Vieraugenprinzip einschalten (`defaults.four_eyes`, `PUT /api/projects/:id/four-eyes`, nur Browser-Sitzung, Audit `project.four_eyes_updated`). Standard ist aus; dann ändert sich nichts.

- Wer einen Lauf gestartet hat (auch Wiederholung und Nachbessern), darf dessen Freigaben externer Aktionen und den Merge der Pull Request nicht bestätigen. Ablehnen bleibt erlaubt. Der Server antwortet mit 403 `approvals.four_eyes_required`; die Oberfläche deaktiviert „Freigeben“ mit Erklärung.
- Die Regel gilt auch für den Besitzer. Gibt es im Projekt keine zweite berechtigte Person (anderer Besitzer, Leitung oder Prüfung), ist die Selbstfreigabe möglich und steht als `approval.self_approved_no_peer` im Audit-Log.
- Das Audit-Ereignis der Entscheidung enthält `started_by` und `decided_by`. Tokens können nie freigeben.
- Der Starter wird aus dem Karten-Ereignis `run_queued` abgeleitet; Läufe, die nur nach einer Antwort oder Entscheidung fortsetzen, zählen den Antwortenden nicht als Starter. Läufe durch Zeitplan oder System haben keinen Starter.
