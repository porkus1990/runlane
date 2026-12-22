# Runlane · Lokaler Prüfstand zum Ausbauplan

Der Ausbau startet bei `76c5479d7796f2c2b1ff64adfb6862e56d3e4c27`. Die Änderungen betreffen den angemeldeten Arbeitsbereich, Server, Datenbank, Runner, Paketbau und lokale Prüfungen. Die folgenden Angaben betreffen einen Entwicklungsstand. Sie erteilen keine Freigabe für fremde Repositories, kostenpflichtige Läufe oder externe Aktionen.

## Was sich beim Ausprobieren ändert

1. **Projekt und Planung**. In der Projektansicht führt „Aufgabenplanung“ zum Plan. Projektwissen hat eigene Versionen. Erfasse Anforderung, Schritte, Abhängigkeiten, Werkzeuge, Preisgrundlage und Ziel. Prüfe den Vorschlag, bevor du bestätigst. Das Überführen in Karten und die Vergabe an einen Runner sind getrennte Schritte. Bei einer geänderten Grundlage ist eine neue Prüfung nötig.
2. **Ausführung**. Das Projektprofil entscheidet über den Zugriff. „Ohne Shell“ verlangt einen kompatiblen Runner und schließt unsichere Repository-Zugänge aus. Für Isolation fehlt noch ein attestierter VM-Dienst. Ein abgelehnter Start wechselt nicht selbständig in ein schwächeres Profil.
3. **Kosten**. Die strikte Budgetkontrolle braucht eine aktuelle Preisversion und eine technisch durchsetzbare Obergrenze. Der lokale Testausführer demonstriert Reservierung, Ablauf, Abrechnung und Sperre. Geplante Zuweisungen an echte Anbieter bleiben bis zu einem belastbaren Nachweis gesperrt. Bestehende normale Läufe ohne strikten Modus können weiterhin Kosten verursachen. Vorschau und nachträgliche Messung sind keine Garantie.
4. **Rückfragen und Modelle**. Ein Agent kann Antwortoptionen mit Empfehlung und Konsequenzen senden. Die Antwort bleibt bearbeitbar. Die Modellübersicht zählt Wiederholungen und fehlende Kosten getrennt. Ein Vergleich braucht mindestens 20 vergleichbare Fälle je Gruppe und ändert keine Auswahl automatisch.
5. **Verbindungen**. Unter Einstellungen zeigt „Konnektoren und Nachweise“ alle K/V-Paare und die Browserprüfung. „Tickets, Wissen und Chat“ bietet eine Vorschau für ausgewählte Quellen. Der Import einer unbekannten Quelle begründet keine Schreibfreigabe. [Quellen und Versand](quellen-und-versand.md), [Discord](discord.md), [Sentry](sentry.md), [Gmail](gmail.md) und [Kalender](google-calendar.md).
6. **Anmeldung**. Vor dem Aktivieren verpflichtender OIDC-Anmeldung müssen bestätigter MFA-Kontext und frische Anmeldezeit verfügbar sein. Prüfe den Rückweg mit einem zweiten Administrator. [Betriebsgrenzen und OIDC](enterprise.md).

7. **Übergabe**. Bei der Abnahme lassen sich Kriterien, Tests, Prüfsummen und versionierte Ergebnisse für Nachfolger freigeben. Ein Widerruf stoppt die weitere Verwendung. Den Ausgangs-Commit gibt der Prüfer an. Für eine unabhängige Bestätigung am echten Repository fehlen noch Anbieterbelege.
8. **Browserprüfung**. Der Bericht in einer GitHub-Prüfung kann ein frisches lokales Browserergebnis anzeigen. Die [Anleitung zur lokalen Vorschau](lokale-vorschau.md) erklärt den freigabepflichtigen Export, den isolierten Testbetrieb und die Grenzen der Docker-Probe.

## Neue Quellen für Microsoft-Arbeitsbereiche

Im regulären Arbeitsbereich bleiben die [Microsoft-Graph-Verbindungen](graph.md) bis zur Einrichtung deaktiviert. Microsofts Anmeldung an Runlane und die Zustimmung zum Datenzugriff sind getrennt. Unter **Einstellungen → Microsoft Graph** können Eigentümer eigene Zugänge für [Outlook Mail und Kalender](outlook.md), [OneDrive für Unternehmen und SharePoint](microsoft-files.md) einrichten. Eine ausgewählte Datei wird über die Quellenvorschau mit einer Karte verbunden. Eine Bestätigung des Mailversands durch Graph belegt nur die Annahme durch den Dienst.

Die [Azure-DevOps-Integration](azure-devops.md) trennt Arbeitselemente, Repository, Pipeline und Kommentare. Die im Katalog aufgeführten Fähigkeiten werden durch die jeweils eingerichteten Berechtigungen eingeschränkt. Anbieterabnahmen stehen auch für diese Verbindungen aus.

## Plattformen und Freigabe A13

| Ziel | Build und lokale Prüfung | Herausgeber und Rückweg | Entscheidung |
|---|---|---|---|
| Linux x64 | Entwicklungsarchiv, Einrichtung, Neustart und Kopplung lokal geprüft. Updateprobe mit identischer Binärdatei und simulierter Vorgängerversion | Kein veröffentlichter signierter Kandidat. Rückkehr mit einem echten Vorgänger ausstehend | Lokaler Test |
| Linux ARM64 | Nativer Lauf ausstehend | Signatur und Rückkehr offen | Offen |
| Windows x64 | Nativer Lauf und Dienstrechte ausstehend | Signatur und Rückkehr offen | Offen |
| WSL | Fallback simuliert. Eigene Installation ausstehend | Dienst und Rückkehr offen | Offen |
| macOS Intel | Gerätetest ausstehend | Signatur, Notarisierung und Rückkehr offen | Offen |
| macOS Apple Silicon | Gerätetest ausstehend | Signatur, Notarisierung und Rückkehr offen | Offen |
| Teamserver | Kein freigegebener Zielserver | Wiederanlauf und Umzug am Ziel offen | Offen |

Lokales Erproben mit vertrauenswürdigem Material ist möglich. Ein öffentlicher Paket-Release, produktive Schreibrechte und der produktive Mehrmandantenbetrieb bleiben offen. Die externe Prüfung umfasst A08–A11, D07, E09 und V01–V38. Geschützte Testkonten, Kostenrahmen und Nutzertests werden dafür erst in einer getrennten Abnahme benötigt.

## Schema und Rückkehr

Vor einem Upgrade eine Datenkopie und die zugehörigen Schlüssel sichern. Die neuen SQLite-Migrationen führen Kostenbuchungen, Planrevisionen, Wissen, Zuweisungsversuche und Übergaben ein. Vor einem Wechsel zurück die neue Instanz stoppen und die zusammengehörige ältere Sicherung mit dem passenden Programmstand wiederherstellen. Extern bereits ausgeführte Vorgänge vor erneutem Start abgleichen. Eine ältere Datenbank kennt neuere Zustellungen und offene Kosten nicht.

## Prüfen ohne Live-Konto

- [Lokale Messungen und Anbieterbelege](plan-evidence.md) und [Bildzustände](state-evidence.md) dokumentieren getrennte Nachweisarten. Ein grüner Kontoabruf belegt weder Versand noch Widerruf.
- `node scripts/check-readme-media.mjs` prüft die Dateiverweise der beiden README-Sprachen.
- Nach dem Web-Build prüft `node scripts/measure-overview.mjs --pilot` zwei Serien mit je 100 Navigationen und zehn frischen Browserkontexten, Ressourcenzahlen und übertragenen Bytes. Die kalten Kontexte messen leeren Browsercache bei laufendem Server. Für einen belastbaren Vergleich den gleichen Rechner ohne konkurrierende Tests verwenden.
- JavaScript und CSS ab 1 KiB stehen beim Web-Build in Brotli und gzip zur Verfügung, wenn die komprimierte Datei kleiner ist. Der Webserver berücksichtigt `Accept-Encoding`, liefert für ältere Clients das Original und hält angemeldete Nutzerdaten aus dem öffentlichen Asset-Cache heraus.
- `node scripts/measure-board.mjs` verwendet 100, 1.000 und 10.000 synthetische Karten. Laufzeitberichte und private Belege bleiben außerhalb der Versionsverwaltung.

Die [Paketliste](arbeitspakete.md) unterscheidet den vorhandenen Umfang und die ausstehende Abnahme je Auftrag.
