# Sicherheit: Agents und Zugangsdaten

Stand Alpha 2, einschließlich der [Betriebsgrenzen und Projektrollen](enterprise.md).

Grundannahme: Ein Agent kann durch Texte aus Mails, Issues oder Webseiten fremdgesteuert werden (Prompt-Injection).
Er soll deshalb weder Zugangsdaten sehen noch an Freigaben (PLAN 7.4) und harten Sperren (7.5) vorbeikommen.

## Threat-Model

**Zu schützen:** Zugänge im Tresor (Git, Anthropic, Google), das Claude-Abo bzw. der API-Schlüssel auf dem Runner, der
Standard-Branch der Repositories, Wirkung nach außen (Mails, Termine, Kommentare), der Rechner des Runners, Geld.

| Angreifer | Erreicht | Gegenmittel |
|---|---|---|
| Fremde im Netz | Login, Webhooks, `/api/mcp`, `/api/plugin-token` | alles unter `/api/` ist zu, außer mit eigenem Nachweis; argon2id, 10 Versuche je Minute und Adresse; Einrichtung nur mit Einmal-Token (Link nur auf stdout und in einer 0600-Datei, nie im Log); Leerlauf-Timeout und eigene Sitzungsliste; Webhooks signiert und nur ein Hinweis (D-105) |
| Fremde Webseite im Browser des Besitzers | Anfragen mit dessen Cookie | `SameSite=Lax`, `HttpOnly`, Origin-Prüfung (auch WebSocket), `X-Frame-Options: DENY`; Markdown ohne rohes HTML und ohne nachgeladene Bilder |
| Verlorenes oder zu weit gereichtes API-Token | Board, Läufe starten | kein Freigeben, keine Verbindungen, Plugins, Repositories, Befehle oder Freigabestufen (D-330) |
| Text aus Issue, Mail, Webseite, Repository (Prompt-Injection) | den Agent | Freigaben und harte Sperren außerhalb des Modells, kein Push-Recht, keine Shell bei Aktion/Recherche und bei Plugin-Geheimnissen; fremder Text ist im Auftrag markiert (nur ein Hinweis) |
| Fremdgesteuerter Agent | seine Werkzeuge, sein Arbeitsordner, mit Shell der ganze Benutzer | Lauf-Token gilt nur für seinen Lauf; siehe unten |
| Plugin | alles, was der Server darf | nur der Besitzer installiert; gepinnte Versionen, `--ignore-scripts`; bereinigte Umgebung (keine Server-Variablen), eigenes Arbeitsverzeichnis; Prüfsumme des Codes bei jedem Start; optionale Liste erlaubter Quellen; Oberfläche im Sandbox-iframe. Plugins laufen **nicht** abgeschirmt (kein Container, keine Datei- oder Netzsperre); die Manifest-`permissions` sind angefragt und werden nicht erzwungen |

Außerhalb des Modells: ein Angreifer mit Zugriff auf den Rechner oder die Datenbank, und der Besitzer selbst.

## Prüfung AP 6.7

| Bereich | Ergebnis |
|---|---|
| Tresor | AES-256-GCM mit zufälligem IV, Schlüssel 0600, Rotation in einer Transaktion: ohne Befund. Die Werte sind nicht an ihre Zeile gebunden (kein AAD); wer die Datenbank schreiben kann, hat ohnehin alles. |
| Schwärzung | weitere Token-Muster, längstes Geheimnis zuerst, auch Schlüsselnamen; PR-Text und Cloud-Zusammenfassung waren ungeschwärzt; Ergebnisse von Plugin-Werkzeugen werden jetzt geschwärzt |
| Gateway, Freigaben | Hash-Bindung, einmalige Nutzung, Ausführung nur im Gateway: ohne Befund |
| Webhooks | Signatur mit zeitkonstantem Vergleich, Inhalt setzt nie Daten: ohne Befund |
| CSRF | ohne Befund |
| Rate-Limits | hinter einem Proxy galten sie für alle gemeinsam: `RUNLANE_TRUST_PROXY` |
| Web-Terminal | nur Browser-Sitzung mit passendem Origin, nur feste Aktionen: ohne Befund |
| Cloud-Executor | beachtete „ohne Shell“ nicht: behoben |
| Import, Issues | Issue- und Analyse-Karten waren im Auftrag nicht als fremd erkennbar: behoben |
| API-Tokens | konnten Befehle, Repositories und Freigabestufen ändern: behoben. Token-Politik: Pflicht-Ablauf, globale Tokens nur lesend (Schreiben nur mit Bestätigung des Besitzers und höchstens 30 Tagen), Rate-Limit je Token, siehe [Enterprise](enterprise.md) |
| Abhängigkeiten | `pnpm audit`: altes `esbuild` unter `drizzle-kit` (nur Entwicklung), per Override behoben |

## Was geschützt ist

- **Plugin-Gateway und Plugin-Server laufen im Server-Prozess** (`apps/server/src/plugins/host.ts`), auch bei Läufen
  auf einem Remote-Runner. Der Agent bekommt nur `POST /api/mcp/plugins` und sein Lauf-Token. Plugin-Geheimnisse
  stehen weder in `mcp.json` noch in der Umgebung, im Prompt, im Lauf-Ordner oder in der Zuteilung an den Runner
  (Test: `apps/server/src/plugins/secrets.test.ts`).
- Mit dem Lauf-Token erreicht man nur die Werkzeuge dieses Laufs, mit denselben Prüfungen. Es gilt nur, solange der
  Lauf arbeitet. Freigeben geht nur mit Browser-Sitzung (D-212).
- **Läufe ohne Shell** (`claude-code` ohne `Bash`):
  - alle Karten vom Typ `action` und `research`,
  - jeder Lauf, dessen Plugins ein Geheimnis bekommen (auch ein Google-Token bzw. das Ticket dafür).

  Die Datei-Werkzeuge von Claude Code bleiben im Arbeitsordner; `master.key`, die Datenbank und `/proc` sind damit
  für diese Läufe nicht lesbar (geprüft mit Claude Code 2.1.346). Der Runner führt danach auch keine Tests aus, denn
  das wäre Code, den der Agent geschrieben haben kann. Executors, die die Shell nicht wegnehmen können, bekommen
  keine Läufe mit Plugin-Geheimnissen (`shell_lock_unsupported`).
- **Ausgehende Aufrufe an Adressen, die Nutzer oder Browser angeben** (Push-Dienste, ntfy, Git-Server) lösen den Namen
  einmal auf, prüfen alle Antworten und verbinden nur mit der geprüften IP (`packages/providers/src/pinned-fetch.ts`);
  bei https bleibt der Name für Zertifikat und SNI maßgeblich. Push-Dienste müssen öffentlich sein; Git- und
  ntfy-Server dürfen intern liegen (D-200). Umleitungen werden nicht ungeprüft befolgt, Antworten haben Größen- und
  Zeitgrenze.
- Server und Runner öffnen auf `SIGUSR1` keinen Node-Debugger mehr (sonst könnte jeder Prozess desselben Benutzers
  beliebigen Code darin ausführen).

## Projektprofile

Bestehende Projekte verwenden `trusted`. In den Projekteinstellungen kennzeichnet die Auswahl „fremder oder nicht vertrauenswürdiger Code“ ein Projekt als `isolated`. Dieses Profil benötigt einen nachgewiesenen kurzlebigen VM-Worker mit abgesicherter Ausgabe und getrennten Zugriffsdiensten. Die Vergabe bleibt gesperrt, bis diese Grenze verfügbar ist. Eine vom Runner selbst gemeldete VM reicht für die Freigabe nicht aus. Einmal-Container sind im Profil `trusted` verfügbar.

`no_shell` setzt einen Executor mit Werkzeugbegrenzung und aktuellem Fähigkeitsnachweis voraus. Der Server prüft bei Remote-Runnern die vom Betreiber ausgestellte Freigabe für das Projekt bei Vergabe und Wiederaufnahme. Der Runner überspringt Einrichtung, Tests und automatische Veröffentlichung. Wenn ein Lauf ein Plugin-Geheimnis benötigt, gelten dieselben Einschränkungen auch im Profil `trusted`. Ein Profilwechsel sperrt bereits eingereihte Läufe mit der alten Richtlinie.

## Änderungen eines Laufs

Der Runner lädt die Änderungen eines Code-Laufs hoch, damit man sie in Runlane ansehen kann. Er erzeugt sie in einem frischen Repository, das nur die Objekte des Spiegels mitbenutzt: ohne die Git-Konfiguration des Spiegels, des Benutzers und des Systems, ohne externe Diff- und Textkonvertierprogramme. Pfade und Zeilen bleiben Text; die Oberfläche macht unsichtbare und richtungsändernde Zeichen sichtbar, und im Folgeauftrag stehen sie als fremder Text.

Bekannte Geheimnisse und erkennbare Token werden geschwärzt. Ein Geheimnis, das Runlane nicht kennt und dessen Form es nicht erkennt, steht so in `<Daten>/attachments` und damit auch in jeder Sicherung. Wer das Projekt lesen darf, sieht die Änderungen.

## Anhänge an Karten

Hochgeladene Dateien gelten als fremd. Der Server prüft den Typ am Inhalt, lehnt SVG und HTML ab und begrenzt Größe und Anzahl. Namen sind nie Pfade: Auf der Platte heißt die Datei wie ihre ID. Ausgeliefert wird mit `nosniff` und einer CSP, die nichts ausführt; nur Bilder werden angezeigt, alles andere ist ein Download. Ein Runner bekommt nur die Anhänge der Karte seines laufenden Auftrags.

Der Runner legt sie in einen Ordner, den er selbst neu anlegt, und folgt dort keinem Link aus dem Repository. Nach dem Lauf entfernt er ihn, auch nach Abbruch oder Neustart; Commits, die ihn dennoch enthalten, ersetzt er vor dem Veröffentlichen. Was ein Agent bewusst an eine andere Stelle kopiert, verhindert das nicht. Im Auftrag sind Namen und Inhalt als fremder Text gekennzeichnet; das senkt das Risiko eingeschleuster Anweisungen, schließt es aber nicht aus.

## Schlüssel und Geheimnisse der Konfiguration

Geheime Werte der Konfiguration (Tresor-Schlüssel, OIDC-Client-Secret, Metrik-Token, Besitzerpasswort) lassen sich statt als Umgebungsvariable als Datei übergeben (`<NAME>_FILE`, siehe [Betrieb](betrieb.md#geheimnisse-aus-dateien)). Umgebungsvariablen sind für Prozesse desselben Benutzers sichtbar, Dateien mit Rechten `0400` nur für den Eigentümer. Mit `RUNLANE_REQUIRE_EXTERNAL_KEY=1` liegt der Tresor-Schlüssel nie neben der Datenbank. Das Besitzerpasswort wird nur zur Einrichtung gebraucht; der Server warnt, solange es noch gesetzt ist.

## Zustand der Anmeldeabläufe

Offene OIDC- und Google-Anmeldungen liegen verschlüsselt bzw. als Hash in der Datenbank (einmalig, fünf Minuten, je Client-Adresse begrenzt) und überstehen einen Neustart. Details: [Unternehmenseinsatz](enterprise.md#firmenanmeldung).

## Was bei gleichem Betriebssystem-Benutzer offen bleibt

Läuft ein Agent im Profil `trusted` **mit Shell** als derselbe Benutzer und auf demselben Rechner wie
der Server (eingebauter Runner oder ein Runner daneben), dann ist nichts auf diesem Rechner vor ihm sicher. Das
betrifft insbesondere Code- und Neues-Projekt-Karten. Er kann:

| Weg | Folge |
|---|---|
| `<Daten>/master.key` und `runlane.db` lesen | **alle** Geheimnisse des Tresors entschlüsseln |
| `/proc/<pid>/environ` des Servers oder `.env` lesen | `RUNLANE_MASTER_KEY`, falls der Schlüssel dort steht |
| `/proc/<pid>/environ` der Plugin-Server lesen | Geheimnisse eines **gleichzeitig** laufenden Plugin-Laufs |
| `runlane.db` ändern | Freigaben selbst erteilen, Tokens und Sitzungen anlegen |
| `<Daten>/plugins/` ändern | bei Plugins mit Prüfsumme wird die Änderung erkannt und das Plugin startet nicht, bis der Besitzer bestätigt; die Prüfung schützt nicht vor jemandem, der auch die Datenbank ändern kann |
| Dateien anderer Läufe lesen | deren Lauf-Token (nur mit den Prüfungen dieses Laufs nutzbar) |

Außerdem:

- `setup_command`, `test_command` und CI führen Code aus dem Repository aus, auch solchen aus früheren Läufen.
- Der Arbeitsspeicher anderer Prozesse ist nur so weit geschützt wie vom System (Linux: `kernel.yama.ptrace_scope`
  ab 1). Die Umgebung (`environ`) schützt das nicht.
- Ein Runner vor dieser Version kennt „ohne Shell“ nicht: Runner zusammen mit dem Server aktualisieren.
- Ein Agent ohne Shell kann die freigegebenen Werkzeuge weiter im Rahmen der Freigabestufe benutzen. Lesende
  Werkzeuge und `WebFetch` zusammen erlauben bei Prompt-Injection, Gelesenes nach außen zu schicken.

## Weitere offene Punkte

- **Prompt-Injection bleibt möglich.** Die Markierung fremder Texte ist eine Bitte an das Modell. Karten, die ein
  Agent selbst anlegt (`create_card`), und aus dem Cockpit importierte sind nicht markiert.
- **Recherche** darf ins Web: Was sie liest, kann sie dorthin schicken. Stufe `every_step` nimmt die Web-Werkzeuge.
- **Zweiseitige Issue-Spiegelung:** Kommentare und Zusammenfassungen eines Agents werden auf GitHub sichtbar, bei
  öffentlichen Repositories für alle. Geschwärzt wird nur Erkennbares.
- **`codex-cli` und `opencode`** nehmen keine Shell weg (D-273). `gemini-cli` läuft nur mit `RUNLANE_GEMINI_YOLO=1`,
  dann ohne eigene Sandbox. Für Recherche und Aktionen lehnt der Server diese drei Executors ab.
- **Cloud:** nie gegen GitHub ausgeführt; die Action lädt die `.claude`-Einstellungen des Repositorys, und das
  Claude-Secret liegt im Job des Agents.
- **Schwärzung** erkennt kein kodiertes oder zerteiltes Geheimnis; Dateien und Commits des Agents werden nicht
  geprüft.
- **API-Token mit `api:write`** kann weiter Läufe starten, Plugin-Werkzeuge an Karten freigeben (Freigaben bleiben)
  und Kartentexte und Projektregeln schreiben. Es ist wie ein Zugang zum Board zu behandeln.
- Die Zugriffsrechte des Datenordners muss der Betreiber setzen. Der Server beendet Live-Verbindungen bei Abmeldung oder Widerruf. Plugin-Seiten laufen mit eigener CSP in einem isolierten Frame.

## Abhilfe: Server und Agents trennen

Wer Code-Läufe zulässt und Geheimnisse wirklich schützen will, trennt Server und Agents auf Betriebssystem-Ebene:

1. **Anderer Benutzer:** Der Server läuft als eigener Benutzer (Daten-Ordner nur für ihn, `chmod 700`) mit
   `RUNLANE_EMBEDDED_RUNNER=0`. Die Geräteinstallation setzt ein getrenntes Linux-Konto ohne `sudo` und ohne weitere Gruppen voraus. Das
   [Einrichtungsskript](betrieb.md#linux--getrenntes-konto-einrichten) prüft den Zugriff auf Serverdaten, weitere
   private Verzeichnisse und Docker. Der Dienst prüft die Trennung erneut vor jedem Start. Lokale Git-Quellen
   liegen für dieses Konto unter `$HOME/projects`.
2. **Container:** Server im Container (ebenfalls `RUNLANE_EMBEDDED_RUNNER=0`), Runner in einem eigenen Container oder
   auf einem anderen Rechner. Kein gemeinsames Volume, kein Docker-Socket im Runner. Wer auf dem Host `docker` darf,
   kommt an die Daten des Server-Containers.
3. **Anderer Rechner:** Server auf dem VPS, Code-Läufe auf dem PC.

Der eingebaute Runner ist seit Alpha 2 standardmäßig deaktiviert. Nur für getrennte Testsysteme mit `RUNLANE_EMBEDDED_RUNNER=1` einschalten.
Schritt für Schritt: [betrieb.md](betrieb.md#server-und-agents-trennen).

Die Trennung schützt Tresor-Schlüssel, Datenbank und Plugins des Servers. Sie schützt **nicht**, was der Runner selbst
braucht: Ein Agent mit Shell läuft als Benutzer des Runners und kann an dessen Claude-Anmeldung, an das Runner-Token
(D-142), an Dateien anderer Läufe und, während diese laufen, an Geheimnisse aus deren Zuteilung (Git-Token,
API-Schlüssel) kommen. Mit dem Runner-Token kann er sich selbst als dieser Runner anmelden und bekommt dann
Zuteilungen samt diesen Geheimnissen. Deshalb Git-Tokens eng auf die nötigen Repositories begrenzen und den
Branch-Schutz einschalten. Schlüssel und Git-Token gehen nur an freigegebene Runner: „Nur für diese Projekte“ bindet sie an
projektgebundene Runner und Einmal-Worker, „Alle Runner“ ist eine bewusste Ausnahme mit Warnung und Diagnosehinweis
(`secrets_all_runners`); jede Herausgabe steht als `run.secret_released` im Audit-Log
([Reichweite von Schlüsseln](enterprise.md#reichweite-von-schlüsseln)).
