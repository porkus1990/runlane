# GitHub, Gitea und GitLab

Verbindungen legst du unter [Einstellungen](/settings) → „Verbindungen“ an. Das Token wird verschlüsselt gespeichert und nur noch maskiert angezeigt. „Prüfen“ nennt fehlende Rechte.

## GitHub: feingranulares Token

Auf github.com unter **Settings → Developer settings → Personal access tokens → Fine-grained tokens** ein Token erzeugen. Bei „Repository access“ die Repositories wählen, mit denen Runlane arbeiten soll. Unter „Repository permissions“:

| Recht | Stufe | Wofür |
|---|---|---|
| Metadata | Read-only | immer nötig |
| Contents | Read and write | holen und Branches pushen |
| Pull requests | Read and write | Pull Requests öffnen |
| Issues | Read and write | Issues abgleichen |
| Administration | Read and write | **nur**, wenn Runlane neue Repositories anlegen soll (Haken „Darf neue Repositories anlegen“) |
| Actions | Read and write | **nur** für die Ausführung in der Cloud (GitHub Actions) |

Die Verbindungsprüfung testet Metadata, Contents, Pull requests, Issues und bei gesetztem Haken Administration, **nicht** Actions. Sie prüft an einem Repository (dem eingetragenen Test-Repository, sonst dem zuletzt genutzten privaten) und legt dabei nichts an.

Zeigt Runlane den CI-Status eines Pull Requests nicht, kann dem Token zusätzlich „Actions: Read-only“ oder „Commit statuses: Read-only“ fehlen. Der Ablauf wurde noch nicht mit einem echten Token erprobt.

Für vorhandene Repositories mit normalen Code-Läufen lässt sich statt eines Tokens eine GitHub App verbinden (Einstellungen → „GitHub App und Webhooks“). Bisher nur mit Testdaten geprüft.

## Gitea / Forgejo

„Server-Adresse“ angeben (https, http nur für localhost) und unter **Einstellungen → Anwendungen** ein Token erzeugen: „user“ lesen, „repository“ und „issue“ lesen und schreiben.

## GitLab

Server-Adresse angeben und ein Zugriffs-Token mit dem Geltungsbereich „api“ erzeugen.

Gitea und GitLab wurden noch nicht gegen echte Server geprüft. Der Issue-Abgleich und die Cloud-Ausführung gibt es nur für GitHub, und aus Vorlagen-Repositories lässt sich bei GitLab nichts anlegen.

## Pull Requests und Webhooks

Ohne Webhook fragt Runlane offene Pull Requests alle 5 Minuten ab; das reicht für den Betrieb zu Hause. Webhooks lassen sich bisher nur über die API einrichten (`POST /api/connections/:id/webhook`).

## Branch-Schutz

Schalte beim Anbieter einen Schutz für den Standard-Branch ein. Runlane pusht keine Agent-Branches dorthin. Ein Merge durch den Besitzer bleibt eine ausdrückliche Aktion in der Karte. Code-Agents laufen ohne Runlane-Sandbox ([Sicherheit](/help/sicherheit)).

Entferne für die Deaktivierung die Projektverknüpfungen und lösche die Verbindung unter Einstellungen. Widerrufe ein nicht mehr benötigtes Token beim Anbieter.

Der Issue-Abgleich fragt nach dem ersten Lauf nur Änderungen ab und gleicht täglich vollständig ab. Meldet GitHub sein Limit, pausiert er bis zum gemeldeten Zeitpunkt und setzt dann selbst fort; sehr lange Listen werden in Abschnitten geladen, der Dialog „Issues“ nennt den Stand.
