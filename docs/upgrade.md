# Aktualisieren und zurückkehren

Eine Aktualisierung wird zuerst in einem isolierten Datenverzeichnis mit einer bestätigten Sicherung geprüft.
Der bisherige Image-Bezeichner und die Sicherungs-ID bleiben für die Rückkehr erhalten. Niemals zwei Server
gleichzeitig auf dasselbe Datenverzeichnis zeigen lassen.

## API-Versionierung

Die API heißt jetzt `/api/v1/...`. Der bisherige Pfad `/api/...` funktioniert unverändert weiter, liefert aber `Deprecation: true` und einen `Link`-Header auf den Nachfolger; mindestens zwei Nebenversionen lang bleibt er erhalten. Skripte und Integrationen schrittweise auf `/api/v1` umstellen. Webhook-Adressen, Runner-Verbindung und OIDC-/Google-Rückkehradressen bleiben unverändert, nichts ist bei Anbietern umzutragen. Reverse-Proxys müssen `/api/` weiterhin vollständig durchreichen. Siehe [API](api/README.md#versionierung).

## Meldungen in der eigenen Sprache (Migration `system_texts`)

Die Migration ergänzt `card_comments` um die leeren Spalten `code` und `params`; bestehende Daten ändert sie nicht. Ältere Kommentare und ältere Runner zeigen weiter deutschen Text. Runner mit aktualisieren, damit auch ihre Protokollzeilen übersetzt werden. Die Sprache der Benachrichtigungen bleibt Deutsch, bis der Besitzer sie ändert. Ein Rückweg auf die alte Version braucht die Sicherung von vor dem Update.

## Datenschutz-Lebenszyklus (Migration `deleted_at`)

Die Datenbankmigration fügt `users.deleted_at` hinzu (Anonymisierungsmarker, leer für alle bestehenden Konten); sie läuft beim Start automatisch. `DELETE /api/projects/:id` verlangt jetzt `{"confirm":"<Kürzel>"}` im Body und nicht mehr ein archiviertes Projekt. Skripte, die archivierte Projekte ohne Body löschten, müssen das Kürzel mitsenden. Ein Rückweg auf die alte Version braucht die Sicherung von vor dem Update.

## Zustellprotokoll der Benachrichtigungen (Migration `notification_deliveries`)

Die Migration legt die neue, zunächst leere Tabelle `notification_deliveries` an; sie läuft beim Start automatisch und ändert keine bestehenden Daten. Neu ab dieser Version: Benachrichtigungen werden bei vorübergehenden Fehlern wiederholt, das Protokoll wird standardmäßig nach 30 Tagen (gesendet) bzw. 90 Tagen (fehlgeschlagen) bereinigt (`RUNLANE_RETENTION_NOTIFICATIONS_DAYS`, `0` = nie). Die Wiederholung lässt sich mit `RUNLANE_NOTIFY_MAX_ATTEMPTS=0` abschalten. Ein Rückweg auf die alte Version braucht die Sicherung von vor dem Update; die Tabelle bleibt in der Datenbank ungenutzt zurück.

## Benachrichtigungen je Konto (Migration mit `push_devices`)

Die Migration legt `push_devices` und `notification_prefs` an und ergänzt `notification_deliveries.user_id`; bestehende Daten ändert sie nicht. Beim ersten Start danach gehen die verbundenen Push-Geräte einmalig auf den ältesten aktiven Besitzer über; er bekommt wie bisher alle Karten. Schon wartende Push-Nachrichten gehen an seine Geräte. Neu: Als `assignee` wird eine Person (`user:<id>`) nur noch angenommen, wenn sie Zugriff auf das Projekt hat. Ein Rückweg auf die alte Version braucht die Sicherung von vor dem Update.

## Sofort-Abgleich

Nach dem Update prüft der Server aktive Quellen des Konnektors `git-files` alle 10 Sekunden (`git ls-remote`) und gleicht bei Änderungen sowie einmal nach jedem Start ab, auch ohne Zeitplan. Lokale Änderungen an Karten von `two_way`-Links gehen nach wenigen Sekunden an die Quelle. Wer das Prüfen nicht will, setzt `RUNLANE_SYNC_PROBE_SECONDS=0` oder pausiert die Quelle; keine Datenbankmigration. Siehe [Sofort-Abgleich](sync/motor.md#sofort-abgleich).

## Runlane führt den Abgleich (Migration `0013`)

Die Migration ändert nur Daten. Links mit der bisherigen Standardregel `manual` und `git-issues`-Links mit `latest_wins` bekommen `runlane_leads`: Die Quelle ändert keine vorhandene Karte mehr von selbst. Andere gewählte Regeln bleiben. Offene Konflikte bleiben als Hinweise an der Karte; ein beidseitig geändertes Feld wird bis zu deiner Entscheidung nicht gesendet. Bei `git-files`-Quellen wird jedes Element einmal neu gelesen und der Stand des Textes still neu gemerkt, damit die neue Zusammensetzung des Texts keine Hinweise erzeugt. Beim ersten Start bekommen vorhandene Karten zusätzlich einen Herkunftsschlüssel. Ein Rückweg auf die alte Version braucht die Sicherung von vor dem Update.

## Abgleich mit anderen Systemen (Teil der Migration `0007`)

**Vorher sichern.** Die Migrationen laufen beim Start automatisch und ändern keine bestehenden Daten; trotzdem vor dem Update eine Datenbank-Sicherung anlegen und prüfen (`RUNLANE_BACKUP`, siehe [Sichern und Wiederherstellen](betrieb.md#sichern-und-wiederherstellen)). Ein Rückweg auf die alte Version braucht diese Sicherung (der Server startet eine ältere Version nicht auf der migrierten Datenbank, siehe [Rückweg](#rückweg-nach-einem-update)); die neuen Tabellen bleiben dann ungenutzt zurück.

- `0007` legt die zunächst leeren Tabellen `sync_sources`, `sync_boards`, `sync_links`, `sync_items`, `sync_conflicts` und `sync_runs` an.
- Dazu kommt die Ausgangswarteschlange `sync_outbox` (ausgehende Änderungen je Element, ohne Werte).
- Neu: das Abgleichprotokoll wird standardmäßig nach 30 Tagen bereinigt (`RUNLANE_RETENTION_SYNC_RUNS_DAYS`, `0` = nie). Neue Variablen: [Abgleich mit anderen Systemen](betrieb.md#abgleich-mit-anderen-systemen).
- Nach dem Update ist nichts verbunden und nichts läuft: Quellen legt der Besitzer an ([Sync](sync/README.md)).

Bestehende Verknüpfungen behalten ihre Richtung. Weicht bei einer Verknüpfung mit Richtung `import` ein Status oder Feld von der Quelle ab, obwohl der Konnektor schreiben könnte und die Zuordnung das Feld als schreibbar nennt, zeigt die Karte, dass dieser Wert nicht gesendet wird (nicht in den Zählern und Kacheln). Im Dialog der Karte schaltet „Rückmeldung einschalten“ die Rückrichtung je Verknüpfung ein; dabei werden alle bisherigen Abweichungen an die Quelle gesendet.

### Issue-Abgleich auf dem Sync-Motor

Der Motor (Konnektor `git-issues`) ist jetzt der Standard; `RUNLANE_ISSUE_SYNC_ENGINE=0` behält den alten Dienst (veraltet). Beim ersten Start übernimmt eine einmalige, idempotente Umstellung den alten Zustand (verknüpfte Karten, ETags, Fortsetzung, Pause) in Quellen, Links und Elemente, ohne Karten doppelt anzulegen, ohne etwas zurückzuschreiben und ohne weitere Datenbankmigration; Audit `sync.migrated_issue_sync`. Das gilt auch für Repositories über eine GitHub App.

- **Schalter:** nur die Umgebungsvariable (`0` = alter Dienst); `defaults.issue_sync` je Projekt (`off`, `import`, `two_way`) bleibt gültig und stellt die Links um (`off` pausiert sie).
- **Unterschiede** (bewusst, durch das Regelwerk des Motors): `import` hält Karten danach aktuell, Herkunft als `external_ref` mit `provider: sync`, Kommentar-Kopfzeile „(external, git-issues)“, offene Issues nie in Auslöser-Spalten, Änderungen am Issue werden an vorhandenen Karten zu Hinweisen (`runlane_leads`), ein langer Abgleich hält nach 20 Seiten an. Vollständige Liste: [git-issues](sync/git-issues.md#umstellung-vom-alten-abgleich). Alte Routen (`POST /api/projects/:id/issues/sync`) bleiben als veralteter Alias mit `Deprecation`-Header.
- **Rückweg:** `RUNLANE_ISSUE_SYNC_ENGINE=0` setzen und neu starten, mehr nicht. Beim Start gibt der Server den Abgleich an den alten Dienst zurück (E-54): Er gleicht alle Repositories ab, auch die mit Link, und bekommt den Zustand (Basiswerte, Kommentare) aus den Elementen des Motors. Die Links bleiben erhalten, stehen auf „pausiert“ mit dem Hinweis „wartet auf die Umstellung“ (Einstellungen, „Quellen für den Abgleich“), und der Motor führt sie nicht aus (manuelles Ausführen ergibt 409 `sync.link_held`); Quellen löschen ist nicht nötig. Wer die Variable später wieder entfernt, bekommt beim Start eine erneute, idempotente Übernahme dessen, was der alte Dienst inzwischen getan hat: keine Doppelkarten, keine doppelt gesendeten oder gelesenen Kommentare. Immer gleicht genau ein Weg je Repository ab.

### Ablösung des Cockpit-Imports

`POST /api/cockpit-import/preview` und `POST /api/cockpit-import` (hochgeladene Board-Dateien) bleiben mit gleicher Antwort erhalten, tragen aber die Header `Deprecation: true` und `Link: </api/sync/connectors>; rel="successor-version"`. Sie nutzen intern dieselbe Zuordnung wie die neue Quelle (Konnektor `git-files`, Voreinstellung `personal-cockpit`). Der Server liest keine Plugin-Datei mehr; das Plugin „Personal Cockpit“ muss für den alten Weg weiter aktiv sein. Empfehlung: Skripte auf eine Quelle umstellen ([Cockpit](sync/cockpit.md)).

## Plugin-Freigabe je Projekt

Arbeiten in einem Projekt außer dem Besitzer weitere Mitglieder, sind Plugin-Werkzeuge, die eine Verbindung nutzen, nach dem Update dort gesperrt, bis der Besitzer Werkzeuge und Verbindungen freigibt: `PUT /api/projects/:id/plugin-grants` mit `{"tools": ["gmail.send"], "connections": ["<Verbindungs-ID>"]}` (nur Browser-Sitzung des Besitzers; leere Listen heben die Freigabe auf). Betroffene Läufe starten ohne diese Werkzeuge und nennen den Grund im Laufprotokoll. Installationen, in denen nur der Besitzer arbeitet, ändern sich nicht.

Die Migration 0008 legt beim Start den Suchindex an (bei sehr großen Datenbeständen dauert der erste Start entsprechend länger) und verschiebt die Merker verarbeiteter Stripe- und Webhook-Ereignisse in eine eigene Tabelle. Plugin-Aufrufprotokolle älter als 30 Tage werden ab diesem Stand gelöscht (`RUNLANE_RETENTION_PLUGIN_CALLS_DAYS=0` behält sie).

## Alpha-Trockenlauf

`deploy/alpha/upgrade.sh` verlangt zwei ausdrücklich benannte Images, absolute Pfade und eine Datei
`.alpha-test-data` im Wegwerf-Datenverzeichnis. Ohne `--apply` wird nur der Ablaufplan ausgegeben:

```sh
deploy/alpha/upgrade.sh --from runlane:test-base --to runlane:test-candidate \
  --data /tmp/runlane-alpha-data --backup /tmp/runlane-alpha-backups
```

Der Schreibpfad erfordert zusätzlich `RUNLANE_ALPHA_ALLOW_APPLY=1`; er erzeugt zunächst eine Sicherung über
die vorhandene CLI. Ein fehlerhafter Kandidat darf erst nach erfolgreicher Prüfung der Sicherung gestoppt und
durch das vorherige Image mit einer Kopie der Sicherung ersetzt werden.

## Bestehende API-Tokens (Token-Politik)

Tokens, die vor der Token-Politik angelegt wurden, bleiben gültig, auch ohne Ablauf oder als globale Schreib-Tokens.
Sie werden nicht verändert. Einstellungen (Runner) und Systemdiagnose kennzeichnen sie als „unbefristet“ bzw. „global
mit Schreibrecht“. Lege nach dem Upgrade befristete, möglichst projektgebundene Ersatz-Tokens an, stelle die
Verbraucher um und widerrufe die alten. Neu sind `RUNLANE_TOKEN_MAX_DAYS` (Standard 365) und
`RUNLANE_TOKEN_RATE_PER_MINUTE` (Standard 600, `0` = aus). Skripte, die Tokens per API anlegen, ohne `expires_at` zu
senden, erhalten jetzt 90 Tage Laufzeit; globale Schreib-Tokens lassen sich nur noch aus der Oberfläche anlegen.

## Mitglieder ohne Projektzugriff (Upgrade von Alpha 1)

Die Migration `0001_access` ergänzt Identitäten und Mitgliedschaften, ordnet aber niemanden zu. Bisherige Mitglieder (Rolle `member`) können sich danach anmelden, sehen aber kein Projekt. Globale API-Tokens bleiben instanzweit gültig (siehe [Token-Politik](#bestehende-api-tokens-token-politik)).

Vorgehen:

1. Vor dem Update sichern (siehe [Wiederherstellung](#wiederherstellung)).
2. Nach dem Start unter **Einstellungen > System** prüfen: Der Hinweis `members_without_access` nennt die Anzahl aktiver Mitglieder (nicht gesperrt, nicht entfernt, ohne Besitzer), die in keinem Projekt Mitglied sind. Der Diagnose-Export enthält nur den Hinweiscode, keine Zahl und keine Namen.
3. Unter **Einstellungen > Team und Projektzugriff** erscheint dem Besitzer ein Banner. „Mitglieder zuordnen …“ öffnet einen Dialog: Projekt und Rolle (Betrachter, Entwicklung, Prüfung, Leitung) wählen, „Vorschau“ zeigt die Anzahl, „Jetzt zuordnen“ führt aus. Alternativ vergibst du die Rollen einzeln je Mitglied.
4. Per API: `POST /api/team/migrate-access` mit `{ "project_id": "…", "role": "viewer", "user_ids": ["…"], "dry_run": true }` (nur Besitzer-Sitzung; ohne `user_ids` alle betroffenen Mitglieder). Wiederholen ist unschädlich: Wer im Projekt schon Mitglied ist, behält die Rolle. Das Audit-Log bekommt `team.access_migrated` mit Rolle, Anzahl und IDs, ohne Namen oder E-Mail-Adressen.

Rückweg: Zuordnungen lassen sich je Mitglied wieder auf „Kein Zugriff“ stellen; für alles andere die Sicherung vor dem Update einspielen (siehe [Rückweg](#rückweg-nach-einem-update)).

## Umbenennung (Werkbank → Runlane)

Das Update ändert Namen, aber keine Daten. Alles Alte wird weiter gelesen (eine eigene
`docker-compose.override.yml` [vorher anpassen](umbenennung.md#bestehende-compose-installation)); die vollständige Tabelle steht unter
[Umbenennung und Übergang](umbenennung.md). Die Alias-Frist beträgt mindestens zwei Nebenversionen (nicht vor 0.3.0).

1. **Docker Compose:** Dienst, Image und Projekt heißen jetzt `runlane`, die Volumes behalten ihre Namen
   (`werkbank_data`, `werkbank_caddy_data`, `werkbank_caddy_config`), damit der Datenbestand nicht verwaist. Vor dem
   ersten `docker compose up -d --build` mit dem neuen Stand den alten Satz Container beenden, damit der Port frei ist:
   `docker compose -p werkbank down` (ohne `-v`, die Volumes bleiben). Danach `docker compose config` prüfen: das Volume
   `data` muss `werkbank_data` heißen. Wer auf neue Volume-Namen umziehen will, sichert zuerst
   ([Sicherung und Wiederherstellung](betrieb.md)) und stellt die Sicherung in der neuen Installation wieder her.
2. **Umgebungsvariablen:** `WERKBANK_<NAME>` funktioniert unverändert, der Server warnt beim Start einmal je Name. Wer
   die `.env` oder Compose-Dateien anpasst: `RUNLANE_<NAME>` verwenden, der neue Name gewinnt.
3. **Datenordner und Datenbank:** Eine vorhandene `werkbank.db` bleibt in Gebrauch und wird nicht umbenannt. Ein neuer,
   leerer Ordner bekommt `runlane.db`. Liegen beide Dateien im selben Ordner, startet der Server nicht und nennt beide
   Namen: die nicht benötigte Datei entfernen oder wegsichern. Sicherungen mit `werkbank.db` lassen sich
   wiederherstellen.
4. **Sitzungen und Tokens:** Angemeldete Browser bleiben angemeldet (das alte Cookie `werkbank_session` wird gelesen),
   bestehende API-, Worker- und Lauf-Tokens gelten weiter. Neue Tokens beginnen mit `rl_`, `rlw_` und `rlr_`. Skripte
   und Geheimnisfilter, die nach den Präfixen `wb_`, `wbw_` oder `wbr_` suchen, müssen beide Präfixe kennen.
5. **Runner:** Zuerst die Runner aktualisieren (siehe unten). `runlane runner install --server <url>` übernimmt Token,
   Umgebungsdatei und Kopplung aus `~/.config/werkbank-runner/`, richtet `runlane-runner.service` ein und entfernt den
   alten Dienst `werkbank-runner.service`; der Ordner `~/.werkbank-runner` mit Repos und Worktrees bleibt in Gebrauch,
   solange es nur ihn gibt. Unter Windows richtet `install-runner.ps1` ein eigenes Konto ein, koppelt neu und entfernt
   die alte Aufgabe `Werkbank-Runner`. Die Release-Datei heißt jetzt `runlane-runner.mjs`.
6. **Plugins:** Eigene Plugins mit `werkbank.plugin.json` und dem Feld `"werkbank"` laufen weiter und lösen im Plugin-Host
   eine Warnung aus. Zum Umstellen die Datei in `runlane.plugin.json` umbenennen und das Feld in `"runlane"`. In
   Oberflächen bleibt `window.werkbank` ein Alias von `window.runlane`.
7. **Cloud-Ausführung:** Ein Repository mit `.github/workflows/werkbank.yml` funktioniert weiter (Branches `werkbank/…`).
   Die aktuelle Vorlage heißt `runlane.yml` und nimmt beide Branch-Präfixe an; zum Umstellen die neue Vorlage aus den
   Einstellungen übernehmen und die alte Datei löschen.
8. **Browser:** Spracheinstellung, Willkommens-Modus und Favoriten werden aus den alten Schlüsseln übernommen.
9. **Neue Karten** bekommen Branches `runlane/…`; bestehende Karten und Pull Requests behalten ihre Branches.
10. **Mehr als ein Server oder Runner:** Server und Runner dürfen für die Dauer des Updates verschiedene Stände haben
    (der Server sendet die Zugangsdaten und Einschränkungen eines Laufs unter beiden Namen).

Rückweg: Ein älterer Stand liest weder `runlane.db` noch `runlane_session`. Nach einem Rückschritt auf `werkbank.db`
(die Datei wurde nie umbenannt) und mit den Sicherungen vom Update läuft er unverändert; die neuen Tokens mit `rl_`
gelten dann ebenfalls, weil nur ihr Hash gespeichert ist.

## Wiederherstellung

Der Server muss gestoppt sein. `deploy/alpha/restore.sh` prüft Manifest, Datenbank, absolute und getrennte
Pfade und ruft anschließend die bestehende Restore-CLI auf. Die CLI verschiebt vorhandene Daten nach
`before-restore-*`, statt sie zu löschen. Repos und Worktrees sind nicht Teil einer Sicherung und müssen
separat behandelt werden. Vor dem Neustart den [Abgleich nach dem Zurückspielen](betrieb.md#abgleich-nach-dem-zurückspielen) ausführen.

Diese Anleitung und Skripte wurden nur mit synthetischen Testdaten geprüft. Es wurde kein laufender Dienst,
keine produktive Sicherung und kein externes Image verändert.

## Passwortverwaltung (Datenbankmigration)

Das Upgrade fügt `users.must_change_password` und die Tabelle `password_resets` hinzu (additiv, keine Datenänderung). Bestehende Mitglieder behalten `must_change_password = aus`: Sie müssen ihr Passwort nicht ändern und werden nicht abgemeldet. Neue Passwortregeln (mindestens 12 Zeichen, keine häufigen Passwörter) gelten nur für neu gesetzte Passwörter; bestehende Anmeldungen funktionieren unverändert. Siehe [Passwörter](enterprise.md#passwörter).
## Runner vor Server aktualisieren

Für automatisch beauftragte Codex- und Claude-Code-Läufe müssen Runner die Anmeldung pro CLI und den freien Speicher melden. Für Code muss Git verfügbar sein. Entfernte Runner brauchen ein projektspezifisches Token mit Ablaufdatum. Einen älteren Runner zuerst aktualisieren und die Meldung über die neue Verbindung prüfen. Sonst wartet die Automatik auf ein geeignetes Gerät.

Das Runner-Protokoll hat additive Felder für das Fencing gegen Doppelausführung (Epoche je Zuteilung). Zuerst alle Runner, danach den Server aktualisieren. Ein neuer Runner an einem älteren Server arbeitet wie bisher, ein älterer Runner an einem neuen Server wird weiter bedient, bekommt aber `cancel`, sobald der Server seinen Lauf aufgegeben hat. Die Migration fügt `runs.epoch` mit Standardwert 0 hinzu; bereits zugeteilte Läufe bleiben gültig. Neue Runner-Variable: `RUNLANE_RUNNER_SELF_FENCE_SECONDS` (siehe [Betrieb](betrieb.md)).

## Rückweg nach einem Update

Wer nach einem Update zur älteren Version zurückkehrt, darf diese nicht auf der bereits migrierten Datenbank starten: Der Server erkennt das (Schema der Datenbank neuer als der Code), bricht mit Exit-Code 1 ab und ändert nichts. Rückweg:

1. Server stoppen.
2. Den früheren Image-Stand starten, aber mit der Sicherung, die vor dem Update erstellt wurde: `restore <name>` (die neuere Datenbank bleibt in `before-restore-*`).
3. Passenden Tresorschlüssel einsetzen und prüfen. Bei alten Programmständen ohne Startsperre die Instanz isoliert lassen und die späteren Zustellungen, Vergaben und Integrationen vor einer Freigabe am Ziel abgleichen.

`restore --force-newer` umgeht die Prüfung des Sicherungsschemas und ist nur für bewusste Ausnahmen gedacht (z. B. Sicherung ansehen); danach startet ein älterer Server weiterhin nicht.

Der Ablauf für Maintainer, Prüfung durch Nutzer und das Zurücknehmen eines Releases stehen im [Release-Prozess](release.md).
