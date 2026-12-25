# Datenfluss und Löschwege

[English](en/data-flow.md) · [Enterprise](enterprise.md) · [Betrieb](betrieb.md#aufbewahrung)

Diese Übersicht beschreibt, welche Daten Runlane wo speichert und wohin sie fließen. Sie ist technische Dokumentation und keine Rechtsberatung. Rechtliche Texte (Datenschutzerklärung, Verzeichnis von Verarbeitungstätigkeiten, Auftragsverarbeitung) sind Sache des Betreibers.

## Datenkategorien

| Kategorie | Inhalt | Speicherort | Empfänger außerhalb |
|---|---|---|---|
| Konto | Name, E-Mail, Passwort-Hash, Passkeys, OIDC-Subject, Mitgliedschaften, Sitzungen, Reset-Links | Datenbank (`users`, `identities`, `memberships`, `sessions`, `password_resets`) | Identitätsanbieter bei SSO (Anmeldung) |
| Projekt und Karten | Projekte, Spalten, Karten, Kommentare, Verlauf, Zuweisungen, Zeitpläne | Datenbank | Git-/Ticketdienst bei aktiver Verknüpfung (Issues, Pull Requests) |
| Läufe und Transkripte | Prompts, Agentenausgabe, Ereignisse, Kosten, Ergebnisse | Datenbank (`runs`, `run_events`), Runner-Datenordner (`runs/`, `worktrees/`, `repos/`) | Agent-Anbieter (Prompt, Quelltext, Ergebnisse) laut Verbindung des Laufs |
| Verbindungen und Geheimnisse | Tokens und Schlüssel der Anbieter | Datenbank, verschlüsselt (Tresor); Schlüssel in `RUNLANE_MASTER_KEY` oder `master.key` | nur der jeweilige Anbieter |
| Audit | Wer hat wann was getan (Nutzer-ID, Aktion, Ziel, Zahlen) | Datenbank (`audit_log`) | optional Export-Verzeichnis (`RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR`) |
| Anhänge (Dateien der Karten, Änderungen der Läufe, siehe [Betrieb](betrieb.md#anhänge)) | Dateien zu Karten und Läufen | `<Daten>/attachments` und Zeile in `attachments` | Dateien der Karte gehen beim Lauf an den Runner und damit an den Agenten und dessen Anbieter |
| Benachrichtigungen | Ereignistexte (Titel, Status) | Versand ohne Speicherung des Textes; Zustellprotokoll nur mit IDs (auch des Kontos bei Push), Kanal und Fehlercode (30/90 Tage); Einstellungen, Push-Geräte und Auswahl je Konto in der Datenbank, mit dem Konto gelöscht | Web-Push-Dienste, SMTP-Server, Webhook-Ziele laut Einstellung |
| Abgleich mit anderen Systemen | Quellen (Konnektor, Konfiguration ohne Geheimnisse), erkannte Boards, Links mit Zuordnung, je abgeglichenem Element nur ID, Versionen und Feld-Hashes, Konflikte (Feldname, Hashes), Läufe (Zähler, Fehlercodes), Ausgangswarteschlange (Feldnamen, Schlüssel); importierte Titel, Texte und Kommentare liegen als normale Karten in der Datenbank | Datenbank (`sync_sources`, `sync_boards`, `sync_links`, `sync_items`, `sync_conflicts`, `sync_runs`, `sync_outbox`); Bare-Mirror je Repository unter `<Daten>/sync/git-files`; Zugangsdaten und Webhook-Geheimnisse verschlüsselt im Tresor | das angebundene System (Git-Dienst, Plugin-Ziel) laut Richtung, siehe unten |
| Sicherungen | Datenbank, Anhänge, Plugins, optional Schlüssel | Sicherungsordner bzw. externes Ziel | Ziel des Sicherungs-Hooks |

Telemetrie an die Entwickler sendet Runlane nicht (geprüft: keine Analyse-, Tracking- oder Fehlermeldedienste im Servercode). Ausgehende Verbindungen gibt es nur zu den vom Betreiber eingerichteten Verbindungen (GitHub, Gitea, GitLab, Google, Modellanbieter, Quellen des Abgleichs), zu Benachrichtigungszielen und zum optionalen Update-Hinweis. Agenten-CLIs auf dem Runner sprechen mit ihrem eigenen Anbieter; dessen Aufbewahrung regelt der Vertrag mit diesem Anbieter. Quelltext, der in einem Git-Dienst oder einem Agent-Anbieter liegt, wird durch Löschen in Runlane nicht gelöscht.

## Externe Systeme als Quellen und Empfänger

Ein Abgleich ([Sync](sync/README.md)) richtet Datenflüsse nur ein, wenn der Besitzer eine Quelle anlegt; ohne Quelle fließt nichts. Die Zugangsdaten stammen aus einer Verbindung (Tresor), die für das Projekt freigegeben sein muss.

| Richtung | Was Runlane liest | Was Runlane sendet |
|---|---|---|
| `import` | Boards und Elemente (Titel, Text, Status, Labels, weitere Felder, bei `git-issues` optional Kommentare) vom System; sie werden zu Karten, Kommentaren und `external_ref` (IDs, ggf. Adresse) | nur lesende Anfragen mit dem Token der Verbindung (Board-ID, Zeitstempel `since`, Seiten-Cursor) |
| `two_way` | wie `import` | zusätzlich die lokal geänderten Felder der Erlaubnisliste `writable` (z. B. Titel, Text, Status bzw. Spalte); bei `git-issues` Kommentare von Personen (Fähigkeit `comments`); bei `git-files` ein Commit auf einen Zweig oder Pull Request mit der Identität der Quelle (Standard `Runlane <noreply@runlane.invalid>`), nie ein Force-Push. Geschützte Felder (Cockpit: `wer`), `system`-Kommentare (Agenten, importierte Fremdtexte) und Läufe, Transkripte oder Quelltext gehen nie nach außen. Löschen wird nur mit `propagate_delete` und Fähigkeit `delete` weitergegeben. |

- **Webhook-Eingang** (`POST /api/v1/sync/hooks/:link`): kommt von außen und trägt Daten, die nie in Karten übernommen werden; er prüft nur die Signatur und plant einen Pull. Das Geheimnis liegt verschlüsselt im Tresor; die Liefer-IDs zum Wiederholungsschutz liegen nur im Arbeitsspeicher (24 Stunden, höchstens 1000 je Link).
- **Plugin-Konnektoren** laufen im Plugin-Host; sie bekommen die Zugangsdaten der gewählten Verbindung nur für einen Aufruf und erreichen das Netz über den Abrufer des Servers nur zu den Hosts, die das Manifest nennt und der Besitzer bestätigt hat. Was ein Plugin-Ziel mit den Daten tut, regelt dessen Betreiber.
- **Fremde Texte:** Inhalte externer Systeme gelten als fremd (Prompt-Injection); der Abgleich startet nie einen Lauf. Sobald ein Mensch eine importierte Karte in eine Spalte mit Auslöser verschiebt, gilt der normale Weg: Der Inhalt kann dann in einem Prompt an einen Agent-Anbieter landen.
- **Aufbewahrung:** Läufe und Fehlercodes 30 Tage (`RUNLANE_RETENTION_SYNC_RUNS_DAYS`), gelöste Konflikte 90 Tage, offene Konflikte, Elemente und die Ausgangswarteschlange bis zum Löschen von Link, Quelle oder Projekt. Das Audit-Log nennt nur IDs, Zähler und Feldnamen, keine Titel oder Texte. Löschen eines Links oder einer Quelle lässt die Karten stehen; das Löschen des Projekts entfernt alle Sync-Zeilen des Projekts ([Löschwege](#löschwege)). Daten, die schon beim anderen System oder im Repository (auch in Branches und Pull Requests) liegen, löscht Runlane nicht.

## Fristen

Standardmäßig löscht Runlane nichts automatisch (Ausnahmen: Zustellprotokoll der Benachrichtigungen, Abgleichprotokoll und Aufrufprotokolle der Plugins mit Werkzeugeingaben, je 30 Tage, sowie abgelaufene Ereignis-Merker). Fristen setzt der Betreiber über `RUNLANE_RETENTION_RUN_EVENTS_DAYS`, `RUNLANE_RETENTION_CARD_EVENTS_DAYS`, `RUNLANE_RETENTION_RUNS_DAYS`, `RUNLANE_AUDIT_RETENTION_DAYS` und `RUNLANE_RETENTION_ORPHAN_ATTACHMENTS` (siehe [Aufbewahrung](betrieb.md#aufbewahrung)). Worktrees auf Runnern altern nach `RUNLANE_WORKTREE_DAYS` (Standard 14). Sicherungen behalten die Daten bis zu ihrer eigenen Löschung.

## Löschwege

| Was | Weg | Wirkung |
|---|---|---|
| Mitglied entfernen | `DELETE /api/team/:id` | Konto, Identität, Mitgliedschaften, Sitzungen, Reset-Links weg; Verlauf zeigt `user:deleted`; E-Mail, Name und Subject auch in Audit-Details ersetzt |
| Mitglied anonymisieren | `DELETE /api/team/:id` mit `{"mode":"anonymize"}` | wie oben, die Kontozeile bleibt als „Gelöschter Nutzer“ mit gleicher ID; Anmeldung unmöglich |
| Auskunft | `GET /api/team/:id/export` | alle personenbezogenen Daten des Mitglieds als JSON |
| Projekt löschen | `DELETE /api/projects/:id` mit `{"confirm":"<Kürzel>"}` | Zeilen in allen Tabellen, Anhangsdateien, Worktrees, Run-Ordner und Mirror auf dem eingebauten Runner |
| Fristen | Aufbewahrungs-Variablen | siehe oben |

Grenzen: Sicherungen, Audit-Exporte und Daten bei Git-Diensten und Agent-Anbietern bleiben bestehen und müssen vom Betreiber separat behandelt werden. Externe Runner halten ihre Worktrees in eigenem Datenordner; die Projektlöschung erreicht sie nicht, sie altern nach `RUNLANE_WORKTREE_DAYS` oder werden von Hand entfernt. Freitext in Kommentaren, Karten und Prompts wird nicht nach Namen durchsucht. Das Audit-Ereignis `project.deleted` behält die Projekt-ID als Nachweis, ohne Inhalte.
