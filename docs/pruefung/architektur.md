# Architektur und Vertrauensgrenzen

[Abnahmeprotokoll (Vorlage)](abnahmeprotokoll-vorlage.md) · [English](../en/architecture-review.md#architecture)

Diese Beschreibung ist für Prüfer und Betreiber. Datenkategorien stehen in [Datenfluss und Löschwege](../datenfluss.md), der Stand des Produkts unter [Stand und bekannte Grenzen](../enterprise.md#stand-und-bekannte-grenzen). Hostnamen und Werte sind Beispiele.

## Überblick

```text
Browser ──HTTPS──► Reverse-Proxy ──► Runlane-Server ──► SQLite (Datenvolumen)
(Besitzer,         (TLS, HSTS)        (Fastify, REST,     + Anhänge, Plugins,
 Mitglieder)                           SSE, WebSocket)      Sicherungen
                                          │   ▲
                       Lauf-Aufträge      ▼   │  Berichte (WebSocket, Epoche)
                                      Runner (eingebaut | extern | Einmal-Worker)
                                          │
                                          ▼
                        Agent-CLI / Agent-SDK ──► Agent-Anbieter (Internet)
                        Git ──► Git-Dienst (GitHub, Gitea, GitLab)
```

Der Server ist ein Node-Prozess (`apps/server`) mit einer SQLite-Datenbank (`packages/db`, Drizzle). Er ist **ein aktiver Knoten**; eine Sperre im Datenverzeichnis verhindert einen zweiten Server auf demselben Verzeichnis. Die Oberfläche (`apps/web`) ist eine statische React-Anwendung, die der Server ausliefert.

## Komponenten

| Komponente | Ort im Repository | Aufgabe | Vertrauensstufe |
|---|---|---|---|
| Server | `apps/server` | REST unter `/api/v1` (Alias `/api`), Live-Ereignisse (SSE), Runner-WebSocket, Terminal-WebSocket, MCP-Gateway, Webhooks, Planer, Aufbewahrung, Sicherung, Metriken | Kern; hält Tresor-Schlüssel und alle Daten |
| Datenbank | `packages/db` | SQLite (WAL), Migrationen, Repositories; Tresor-Einträge verschlüsselt (AES-256-GCM) | liegt im Datenvolumen des Servers |
| Eingebauter Runner | `apps/server/src/runners/embedded.ts` | führt Läufe im Serverprozess-Benutzer aus; **standardmäßig aus** (`RUNLANE_EMBEDDED_RUNNER=1`) | gleiche Rechte wie der Server |
| Externer Runner | `apps/runner`, `packages/runner-core` | verbindet sich per WebSocket mit dem Server, holt Aufträge, führt Agent und Git aus, hält Arbeitsordner und Ausgangspuffer (Platte) | eigener Host/Benutzer; Token mit Projektbindung |
| Einmal-Worker | `deploy/enterprise/worker.sh`, `Dockerfile` (Ziel `worker`) | Container pro Lauf, ohne Host-Verzeichnisse und Docker-Socket, Einmal-Token | kurzlebig; Egress über Proxy empfohlen |
| Agent-Anbieter | außerhalb | erhält Prompt, Quelltext und Ergebnisse des Laufs; Claude Code, Codex, Gemini, OpenCode (CLI), Agent SDK, Cloud-Executor | nicht vertrauenswürdig für Geheimnisse jenseits des Auftrags |
| Plugins | `plugins/*`, `apps/server/src/plugins` | Kindprozesse des Servers (MCP, Oberflächenseite in isoliertem Frame) | **gleiche Betriebssystemrechte wie der Server**, Stufe a der Isolation |
| Git-Dienste | `packages/providers` | GitHub, Gitea/Forgejo, GitLab: Issues, Pull Requests, Webhooks | extern; Zugriff nur über Tokens im Tresor |
| Identitätsanbieter | extern | OIDC (Authorization Code, PKCE) | extern; erzwingt MFA |
| Benachrichtigungskanäle | `apps/server/src/notify` | Web-Push, ntfy, E-Mail, Webhook; Ziele werden aufgelöst, geprüft und an die geprüfte Adresse gebunden | extern |
| Backup | `apps/server/src/backup`, `deploy/enterprise/backup.sh` | Sicherung der Datenbank und Dateien; Skript verschlüsselt (GPG) und signiert | Ziel außerhalb des Volumes durch den Betreiber |

## Vertrauensgrenzen

1. **Internet ↔ Proxy ↔ Server.** Der Proxy beendet TLS. Der Server nimmt Browser-Anfragen nur mit passendem `Origin` (`RUNLANE_PUBLIC_URL`, `RUNLANE_ALLOWED_ORIGINS`) an, setzt Sicherheitsheader und ein `__Host-`-Cookie bei https. `/metrics` darf der Proxy nicht weiterreichen. Hinter einem Proxy bestimmt `RUNLANE_TRUST_PROXY` die Client-Adresse.
2. **Browser-Sitzung ↔ API-Token ↔ Lauf-Token.** Drei Arten von Zugängen mit unterschiedlichen Rechten: Sitzungen (Rollen je Projekt, Besitzer global), API-Tokens (befristet, optional projektgebunden, nie Freigaben), Lauf-Token (nur der eigene Lauf). Die Klassifizierung jeder Route liegt in `apps/server/src/auth/access.ts`; ein Test verlangt, dass jede registrierte Route klassifiziert ist.
3. **Server ↔ Runner.** Der Runner authentifiziert sich mit einem Runner-Token (Dauer-Runner, Projektbindung empfohlen) oder einem Einmal-Token (Worker, an Lauf und Projekt gebunden). Jede Zuteilung trägt eine Epoche; der Server verwirft veraltete Berichte. Geheimnisse (Anbieter-Schlüssel, Git-Token) gehen nur an Runner, die dafür freigegeben sind (Reichweite je Verbindung).
4. **Runner ↔ Agent.** Der Agent läuft als Kindprozess im Arbeitsordner des Runners und kann alles, was der Runner-Benutzer darf. Ein Git-Worktree trennt nur Dateiänderungen. Beschränkte Läufe (Aktion, Recherche) laufen ohne Shell. Harte Grenzen für Kosten, Token, Schritte und Zeit setzt der Server außerhalb des Modells.
5. **Server ↔ Plugin.** Plugin-Prozesse starten mit bereinigter Umgebung und eigenem Arbeitsverzeichnis, ihre Dateien werden per Prüfsumme überwacht. Sie sind **nicht** durch Container, Datei- oder Netzsperre getrennt; `permissions` im Manifest sind Angaben, keine Sperren.
6. **Server ↔ externe Dienste.** Ausgehende Aufrufe an Adressen, die Nutzer angeben (Push, ntfy, Git-Server), lösen den Namen einmal auf, prüfen jede Antwort und verbinden nur zur geprüften Adresse. Weiterleitungen werden nie ungeprüft verfolgt.
7. **Server ↔ Datenträger/Backup.** Datenbank, Anhänge und Plugins liegen im Datenvolumen. Der Tresor-Schlüssel gehört nicht neben die Datenbank (`RUNLANE_REQUIRE_EXTERNAL_KEY=1`). Die automatische Sicherung liegt unverschlüsselt im Volume; verschlüsselte, signierte Sicherungen erzeugt das Skript `backup.sh`.

## Zustand und Nebenläufigkeit

- Läufe: Zustandsautomat im Server (`apps/server/src/runs`); Zuteilung als atomares `UPDATE … WHERE status='queued'`; Epoche (`runs.epoch`) als Fencing; Wiederholung mit Backoff; Ablauf wartender Läufe.
- Anmelde-Zähler, offene OIDC-/Google-Anmeldungen und Sitzungen liegen in der Datenbank.
- Runner: Ausgangspuffer pro Lauf als append-only Datei, Neuversand nach Neustart; Prozessgruppen-Datei und Worktree-Sperre gegen verwaiste Agenten; Selbstabschaltung ohne Serververbindung (`RUNLANE_RUNNER_SELF_FENCE_SECONDS`).
