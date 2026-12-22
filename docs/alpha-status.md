# Alpha-Funktionen und Nachweise / Alpha capabilities and evidence

[Deutsch](../README.md) · [English](../README.en.md)

| Funktion / Capability | Status | Nachweis oder Grenze / Evidence or limitation |
|---|---|---|
| Code-Lauf / Code run | In der Vorschau mit Claude Code und Codex CLI belegt / Observed in the preview with Claude Code and Codex CLI | Die Kandidatentests decken Branch, Rückfrage und Review mit einem lokalen Test-Repo ab. / Candidate tests cover branch, question and review using a local test repo. |
| Einstellungen, Demo, DE und EN / Settings, demo, German and English | Kandidat / Candidate | Browser-Smoke und Installationsassistent geprüft. Die vollständige Sprach- und Gerätematrix ist ein eigener Abnahmeschritt. / Browser smoke checks and onboarding passed. The full language and device matrix has separate acceptance criteria. |
| GitHub | PR und Merge in der Vorschau belegt / PR and merge observed in the preview | Der vollständige Live-Ablauf bleibt Teil der Kandidatenabnahme. / The full live workflow remains part of candidate acceptance. |
| Gitea, Forgejo und GitLab / Git connections | Ungeprüft mit echten Konten / Unverified with real accounts | Simulierte Tests verfügbar. / Covered by simulated tests. |
| Agent SDK, zusätzliche CLIs, Cloud und Web-Terminal / Agent SDK, other CLIs, cloud and web terminal | Experimentell / Experimental | Anbieter, Plattformen und Kostenberichte variieren. / Providers, platforms and cost reporting vary. |
| Google OAuth und Zustellungen / Google OAuth and delivery | Ungeprüft mit echten Konten / Unverified with real accounts | Prüfe externe Aktionen einzeln vor Nutzung. / Verify external actions individually before use. |
| Backup, Restore und Upgrade / Backup, restore and upgrade | Mit synthetischen Daten geprüft / Tested with synthetic data | Ein Docker-Probelauf prüfte den Versionswechsel und die Rückkehr über eine Sicherung. / A Docker rehearsal covered the version change and rollback from a backup. |
| Nativer Windows-Runner / Native Windows runner | Ungeprüft / Unverified | WSL und natives Windows sind getrennte Betriebswege. / WSL and native Windows are separate environments. |
| PR für lokale Ordner, Agent-Sandbox / PRs for local folders, agent sandbox | Nicht unterstützt / Unsupported | Lokale Läufe hinterlassen einen Branch. / Local runs leave a branch. |
| [GitHub App und n8n](integrations.md) | Simuliert / Simulated | Repository-Auswahl, Widerruf, PR, signierte Ereignisse, Entwürfe und Wiederholung. Live-Konten offen. / Repository selection, revocation, PR, signed events, drafts and retries. Live accounts pending. |
| [Linear, Jira, Sentry](quellen-und-versand.md) | Simuliert / Simulated | Manueller Abgleich je Ticket oder Gruppe. Kommentare in Linear und Jira. / Manual refresh per issue or group. Comments in Linear and Jira. |
| [Drive, Docs, Notion](quellen-und-versand.md) | Simuliert / Simulated | Einzelne Versionen und erneute Leseprüfung. / Individual versions with renewed read checks. |
| [Weitere Lesequellen und Stripe](quellen-und-versand.md) | Lokal mit Testantworten / Local fixtures | Einzelobjekte, keine Zahlungsaktionen. Anbieterabnahmen offen. / Selected objects only. No payment actions. Live verification pending. |
| [Planung und Betriebsgrenzen](umsetzungsstand.md) | In Entwicklung / In development | Strikte Budgetgrenzen nur im lokalen Test abgesichert. / Enforceable cost ceilings verified only on the local fixture. |
| [Slack und Teams](quellen-und-versand.md) | Simuliert / Simulated | Freigegebene Antworten im Thread und optionale Alarme. / Approved thread replies and optional alerts. |

[Betrieb](betrieb.md) · [Operations](en/operations.md) · [Sicherheit](../SECURITY.md) · [Security](en/security.md)
