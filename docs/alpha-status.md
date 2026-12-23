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
| Plugins / Plugins | Stufe a der Isolation / Isolation stage a | Bereinigte Umgebung, Prüfsumme, Quellenliste. Keine Container-Isolation; `permissions` im Manifest nicht erzwungen. / Sanitised environment, digest, source list. No container isolation; manifest `permissions` not enforced. |
| Anmeldung und MFA / Sign-in and MFA | OIDC mit synthetischem Anbieter getestet / OIDC tested with a synthetic provider | Kein echter Unternehmens-IdP geprüft; MFA nur über den Anbieter; kein SAML/SCIM. / No real corporate IdP verified; MFA via the provider only; no SAML/SCIM. |
| Automatische Sicherung / Automatic backup | Unverschlüsselt im Volume / Unencrypted inside the volume | `deploy/enterprise/backup.sh` verschlüsselt und signiert; der Restore prüft Signatur und Schema-Version. / `deploy/enterprise/backup.sh` encrypts and signs; restore checks signature and schema version. |
| Worker-Profil / Worker profile | Skripte und Tests vorhanden, Docker-Lauf ist Betreiberschritt / Scripts and tests exist, the Docker run is an operator step | Server-Verbindung des Runners ohne Proxy; Egress-Proxy nur als Beispiel. / The runner's server connection has no proxy; the egress proxy is an example only. |
| Release-Workflow / Release workflow | Nie in GitHub Actions ausgeführt / Never run in GitHub Actions | Standard ist ein Trockenlauf; ein Docker-Test des Workflows steht aus. / The default is a dry run; a Docker test of the workflow is outstanding. |
| API-Vertrag / API contract | `/api/v1` mit OpenAPI und Vertragstest / `/api/v1` with OpenAPI and contract test | 123 von 149 Operationen mit allgemeinem Objekt als Erfolgsschema. / 123 of 149 operations use a generic object as the success schema. |
| Anhänge / Attachments | Kein Upload / No upload | Tabelle und Ordner vorbereitet; keine Größen- oder Typgrenzen, weil nichts hochgeladen werden kann. / Table and folder are prepared; no size or type limits because nothing can be uploaded. |
| Datenbank / Database | SQLite, ein Knoten / SQLite, single node | Postgres nur als Entscheidungsvorlage; keine Hochverfügbarkeit. / Postgres only as a decision paper; no high availability. |
| Unabhängiges Audit / Independent audit | Nicht durchgeführt / Not performed | Unterlagen: [pruefung](pruefung/architektur.md), [Architecture and acceptance](en/architecture-review.md). / Documents: [pruefung](pruefung/architektur.md), [architecture and acceptance](en/architecture-review.md). |

## Verzeichnis der Integrationen / Integrations directory

Die Seite „Integrationen“ kennzeichnet jeden Dienst so wie diese Tabelle. / The "Integrations" page labels each service as this table does.

| Dienst / Service | Kennzeichnung / Label | Grundlage / Basis |
|---|---|---|
| `github` | Geprüft / Verified | Pull Request und Merge in der Vorschau; Issue-Abgleich offen. / Pull request and merge in the preview; issue sync pending. |
| `gmail` | Experimentell / Experimental | Kein echtes Google-Konto geprüft. / No real Google account verified. |
| `google-calendar` | Experimentell / Experimental | Kein echtes Google-Konto geprüft. / No real Google account verified. |
| `linear` | Experimentell / Experimental | Simuliert. / Simulated. |
| `sentry` | Experimentell / Experimental | Simuliert. / Simulated. |
| `n8n` | Experimentell / Experimental | Simuliert. / Simulated. |
| `googledrive` | Experimentell / Experimental | Simuliert. / Simulated. |
| `notion` | Experimentell / Experimental | Simuliert. / Simulated. |
| `jira` | Experimentell / Experimental | Simuliert. / Simulated. |

[Betriebs-Checkliste](betriebs-checkliste.md) · [Operations checklist](en/operations-checklist.md) · [Betrieb](betrieb.md) · [Operations](en/operations.md) · [Sicherheit](../SECURITY.md) · [Security](en/security.md)
