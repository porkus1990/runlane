# Entscheidungsvorlage: Postgres neben SQLite

[English](../en/decisions/postgres.md)

**Status: Vorlage, nicht beschlossen, nicht umgesetzt.** Grundlage ist DECISIONS E-07: SQLite bleibt das Einzelknotenprofil; für Postgres wird nur der Schnitt vorbereitet. Dieses Dokument enthält ausschließlich gezählte Werte aus dem Code (Stand dieses Zweigs, gezählt mit `grep`) und Fragen an den Betreiber. Aufwände in Tagen oder Stunden werden bewusst nicht genannt, weil es dafür keine Messung gibt.

## 1. Ist-Zustand

- Datenbank: SQLite über `better-sqlite3` (`packages/db/package.json`), Zugriff über Drizzle ORM. Der Typ `Db` ist `BaseSQLiteDatabase<'sync', …>` (`packages/db/src/database.ts`, Zeile 11): alle Abfragen laufen synchron im Prozess des Servers.
- Repositories: 28 Dateien in `packages/db/src/repositories/` und 26 in `packages/db/src/schema/` (jeweils einschließlich Hilfsdateien wie `index.ts`), 10 Migrationen (`packages/db/drizzle/0000` bis `0009`), Drizzle-Dialekt `sqlite` (`packages/db/drizzle.config.ts`).
- Ein Prozess je Datenverzeichnis: `apps/server/src/instance-lock.ts` verhindert einen zweiten Server (Sperrdatei plus SQLite-Probe).
- Zustand im Prozess oder in der Datei: Warteschlange und Zuteilung (`claim`) in `apps/server/src/runs/service.ts` und `runners/dispatcher.ts` (dazu `runners/memory-dispatcher.ts`), Verbindungen der Runner im `runners/hub.ts`, Zähler gegen Anmeldeversuche (`auth/login-guard.ts`, Tabelle `login_attempts`), offene Anmeldeabläufe (Tabelle `auth_pending`).
- Backup: `packages/db/src/backup.ts` nutzt die SQLite-eigenen Mittel; Restore und Prüfung in `apps/server/src/backup/`.

## 2. Gezählte Größen (Schätzgrundlage)

| Größe | Wert | Zählweise |
|---|---|---|
| Aufrufstellen `repos.<Repository>.<Methode>` in `apps/server/src`, ohne Tests | 485 in 78 Dateien | `grep -rEo "\brepos\.[a-zA-Z]+\.[a-zA-Z]+"` |
| dieselben Aufrufe inklusive Tests | 883 | gleiche Zählung ohne Testausschluss |
| meistgenutzte Repositories (ohne Tests) | `cards` 64, `auditLog` 49, `runs` 45, `projects` 45, `settings` 40, `jobs` 40, `columns` 30 | Präfix-Zählung |
| `.transaction(`-Aufrufe in Nicht-Testcode | 19 (davon 3 über `db.$client.transaction`, also direkt `better-sqlite3`) | `grep -rnE "\.transaction\("` |
| Stellen mit `$client` (rohes `better-sqlite3`) | 31 | `grep` |
| Stellen mit ``sql` `` (Drizzle-SQL-Fragmente, dialektabhängig) | 41 | `grep` |

Aus den Zahlen folgt nur die Größenordnung der Berührungspunkte: Jede der 485 Aufrufstellen müsste `await` bekommen, und die aufrufenden Funktionen würden asynchron. Wie viele Funktionen dadurch zusätzlich betroffen sind, wurde nicht gezählt und muss vor einer Schätzung per Typprüfung ermittelt werden (Spike, siehe Reihenfolge).

## 3. Vom Betreiber vorab festzulegende Zielwerte

Ohne diese Werte ist die Entscheidung nicht sinnvoll zu treffen. Es gibt keine Standardwerte.

1. **RPO** (wie viel Datenverlust ist tragbar) und **RTO** (wie lange darf der Ausfall dauern).
2. **Mandanten**: eine Instanz je Kunde (wie heute) oder mehrere Mandanten in einer Datenbank. Letzteres wäre eine eigene, größere Produktentscheidung (Zeilentrennung, Rechte).
3. **Regionen**: Datenhaltung in einer Region oder mehreren (Datenschutz, Latenz).
4. **Spitzenlast**: gleichzeitige Nutzer, Läufe und Runner. Es gibt dafür noch keine Messung auf Postgres; die Lasttestvorbereitung (HT-3) misst nur SQLite.
5. **Anzahl Knoten**: ein Server mit externer Datenbank oder mehrere Server hinter einem Verteiler (Mehrknotenbetrieb).
6. Betrieb der Datenbank: verwalteter Dienst oder selbst betrieben (Backup, Updates, Verantwortung).

Reicht ein Server mit SQLite (Einzelknoten), ist die Antwort „nicht umsetzen“.

## 4. Der nötige Schnitt

### 4.1 Asynchrone Repositories
`BaseSQLiteDatabase<'sync'>` erlaubt `.get()`, `.all()`, `.run()` ohne `await`. Postgres-Treiber sind asynchron. Der Schnitt: Repository-Methoden liefern `Promise<…>`, `Db` wird dialektneutral (eigener Typ), alle 485 Aufrufstellen und ihre Aufrufer werden asynchron. Vorschlag: zuerst die Repositories auf SQLite asynchron machen (Wrapper, Verhalten gleich), dann erst einen zweiten Dialekt ergänzen. So bleibt jeder Schritt mit der vorhandenen Testsuite prüfbar.

### 4.2 Transaktionen
Heute synchron, prozesslokal und implizit atomar, weil nichts dazwischenläuft: `claim` und Zuteilung (`runs/service.ts`), Zähler, `loginGuard`, `auth_pending`, Karten-Einfügeposition (`repositories/cards.ts`), Löschwege (`privacy/*`), Schlüsselrotation (`vault/rotate.ts`). Unter Postgres laufen mehrere Server und Verbindungen gleichzeitig; jede dieser Stellen braucht eine bewusste Isolationsstufe, bedingte Updates (`UPDATE … WHERE status = 'queued'`) oder `SELECT … FOR UPDATE SKIP LOCKED`. Die 3 direkten `better-sqlite3`-Transaktionen (`modules/team.ts`, `modules/oidc.ts`, `modules/auth.ts`) müssen zuerst auf die Drizzle-Schnittstelle umgestellt werden.
Die Lock-Datei (`instance-lock.ts`) würde bei Mehrknotenbetrieb entfallen; an ihre Stelle träte eine Datenbanksperre (z. B. Advisory Lock) nur noch für Aufgaben, die genau einmal laufen müssen (Zeitplaner, Aufbewahrung).

### 4.3 Migrationsstrategie
Drizzle kennt je Dialekt eigene Schema-Definitionen (`sqlite-core` gegen `pg-core`) und eigene Migrationsordner. Vorschlag: getrennte Ordner (`drizzle/sqlite`, `drizzle/postgres`), zwei `drizzle.config`-Dateien, ein gemeinsames Schema nur dort, wo Typen übereinstimmen; die 26 Dateien müssten pro Dialekt gepflegt oder aus einer Quelle abgeleitet werden. Bestehende SQLite-Installationen behalten ihre Reihenfolge `0000` bis `0009` unverändert. Daten von SQLite nach Postgres brauchen ein Übernahmewerkzeug mit Zeilenzahl- und Prüfsummenabgleich; es gibt keines.

### 4.4 Jobs und Lease-Tabelle
Die Tabelle `jobs` hat bereits `lease_until` und den Index `jobs_due` (`schema/jobs.ts`). Für mehrere Knoten braucht es einen Besitzer-Eintrag (Knoten-ID), Verlängerung der Lease und Übernahme nach Ablauf, dazu die Fencing-Epoche der Läufe (DECISIONS E-09), die schon besteht. Der Hub der Runner-Verbindungen (`runners/hub.ts`) ist heute prozesslokal; Nachrichten an einen Runner, der an einem anderen Knoten hängt, bräuchten einen Zwischenweg (Benachrichtigung über die Datenbank oder Sitzungsbindung am Verteiler).

### 4.5 Verbindungen und Pool
Heute: eine Verbindung im Prozess. Postgres: ein Pool mit fester Obergrenze je Knoten, Zeitlimits für Abfragen, TLS zur Datenbank, Wiederaufbau nach Trennung, `/ready` prüft die Datenbank. Die Pool-Größe ergibt sich aus der Spitzenlast (Abschnitt 3) und `max_connections` der Datenbank; ohne Messwerte keine Zahl.

### 4.6 Backup
SQLite: Datei-Backup mit Prüfung. Postgres: logische Sicherung (`pg_dump`) und/oder kontinuierliches Archiv mit Wiederherstellung auf einen Zeitpunkt; das erreicht ein niedriges RPO nur mit Betreiber-Infrastruktur. `deploy/enterprise/check-backup.sh` müsste um einen Postgres-Pfad erweitert werden; die Signaturprüfung der Sicherung muss erhalten bleiben.

### 4.7 Testmatrix
Die Testsuite läuft heute gegen SQLite im Speicher oder in Dateien. Vorschlag: dieselben Repository-Tests in einer Matrix `sqlite` und `postgres` (Postgres als Dienst-Container im CI-Job), Nebenläufigkeitstests für `claim` mit mehreren Verbindungen, Migrationstest je Dialekt (leere Datenbank und Upgrade), Lasttest (HT-3) je Dialekt. Das Ergebnis ist ein zusätzlicher CI-Job; die Laufzeit ist nicht gemessen.

## 5. Risiken

- Teilweise Umstellung: Eine einzige vergessene synchrone Annahme (z. B. „zwischen zwei Aufrufen ändert sich nichts“) erzeugt unter Postgres Rennen, die unter SQLite nie auftreten. Mitigation: Nebenläufigkeitstests vor der Umstellung schreiben.
- Zwei Dialekte doppeln die Pflege von Schema, Migrationen und Fehlern; das Gesamtprodukt wird nur so zuverlässig wie der schwächere Pfad.
- Dialektabhängiger Code: 41 SQL-Fragmente und 31 `$client`-Stellen (Abschnitt 2).
- Betriebsrisiko: Wer Postgres wählt, trägt Backup, Updates und Verfügbarkeit der Datenbank.
- Datenübernahme ohne Werkzeug.
- Hub der Runner und Ereignisse im Prozess: Mehrknotenbetrieb ist mehr als der Datenbankwechsel.

## 6. Empfohlene Reihenfolge (falls der Betreiber Zielwerte setzt, die SQLite nicht erfüllt)

1. Zielwerte aus Abschnitt 3 schriftlich festlegen; prüfen, ob SQLite mit besserem Backup (Replikation der Datei) genügt.
2. Nebenläufigkeitstests für `claim`, Zähler und `auth_pending` ergänzen (laufen noch auf SQLite).
3. Spike: `Db`-Typ dialektneutral und Repositories asynchron machen, nur Typprüfung, um die tatsächliche Zahl betroffener Funktionen zu zählen; danach erst eine Aufwandsschätzung.
4. Die drei direkten `better-sqlite3`-Transaktionen und die `$client`-Stellen hinter die Repositories ziehen.
5. Repositories asynchron auf SQLite umstellen (Verhalten unverändert, alle Tests grün).
6. Postgres-Schema, Migrationsordner und Testmatrix im CI.
7. Jobs mit Besitzer und Lease, Hub über Datenbank-Benachrichtigung.
8. Übernahmewerkzeug und Backup-Pfad, dann Pilot mit einem Betreiber.

Nicht Teil dieser Vorlage: Änderungen am Datenbankcode, neue Pakete, Zusagen zu Zeitplan oder Kosten.
