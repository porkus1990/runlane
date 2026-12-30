# Projektautomatik

Alle Aufrufe erfordern eine Sitzung im regulären Arbeitsbereich. Lesende Projektmitglieder können den Status sehen. Änderungen erfordern eine Besitzersitzung. Bei einem Konflikt mit einer neueren Version liefert der Server HTTP 409. Ein Import oder eine Änderung der Spaltenzuordnung allein startet keine Arbeit.

| Methode und Pfad | Verhalten |
| --- | --- |
| GET /api/projects/:id/automation | Gibt die Richtlinie, Befugnisse, Anzahl vorhandener und aktiver Karten sowie den Stand der Aufträge zurück. |
| POST /api/projects/:id/automation/preview | Prüft eine vollständige Richtlinie gegen die aktuelle Version ohne sie zu speichern. |
| PUT /api/projects/:id/automation | Speichert eine versionierte Richtlinie. Fachliche Änderungen entwerten frühere Mandate. Eine Pause stoppt neue Vergaben. |
| GET /api/cards/:id/automation | Gibt Richtlinie und aktuellen Auftrag zurück. |
| POST /api/cards/:id/automation | Erfordert action, version, policy_version und operation_id. Für start, start_series und retry zusätzlich updated_at der gelesenen Karte mitsenden. pause, resume, revoke und cancel betreffen nur die angegebene Version. |
| POST /api/plans/:id/automation | Beauftragt die bereits bestätigte und in Karten überführte Planrevision mit revision, policy_version und operation_id. Die Regeln für unabhängige Übergaben gelten weiterhin. |
| GET /api/projects/:id/automation/sentry | Zeigt verfügbare Projektbindungen und überwachte Gruppen nur für Besitzer. |
| POST /api/projects/:id/automation/sentry | Bindet eine bestätigte Gruppe und Release an die aktuelle Projektregel. |
| DELETE /api/projects/:id/automation/sentry/:watchId | Entzieht die Freigabe zur Überwachung. |

Die Freigabe einer wiederkehrenden Vorlage erfordert `start_series`. Das Erteilen eines Einzelauftrags auf einer Serie wird abgelehnt. Eine Antwort auf eine Auftragsfrage bindet der Client mit `question_id` an die aktuelle Frage. GET und PUT `/api/me/notifications` gelten jeweils für das angemeldete Konto. Die optionalen Felder `events.daily` und `events.quiet` steuern die Tagesübersicht und die Ruhezeit. `from` und `until` sind unterschiedliche ganze UTC-Stunden zwischen 0 und 23.

Ausführliche Felder stehen in der [OpenAPI-Beschreibung](openapi.json). Bei ausbleibender Antwort dieselbe Vorgangskennung und dieselben Eingaben verwenden. Eine Wiederholung liefert den aktuellen Zustand, ohne den Befehl erneut auszuführen.

## Zustand einer Karte

Jede Karte mit Auftrag hat genau einen Zustand. Er steht als `state` in `GET /api/cards/:id/automation`, in der Antwort der Befehle und in jeder Zeile von `GET /api/workspace` (außer `view=counts`). Die alten Felder bleiben. Ohne Auftrag, in der Beobachtung oder bei ausgeschalteter Automatik ist `state` `null` bzw. fehlt.

| Feld | Bedeutung |
| --- | --- |
| `id` | `run`, `wait`, `limit`, `hold`, `check`, `merge`, `ask`, `you` oder `done` |
| `code` | genauer Grund; Texte dazu stehen im Namensraum `state` der Oberfläche (`code.<code>`) |
| `primary` | Hauptknopf oder `null` |
| `secondary` | weitere Knöpfe |
| `needsYou` | ein Mensch ist gefragt |
| `until` | bei `limit`: Ende der Sperre |
| `waitsFor` | bei `dependency`: Kennung der Karte, auf die gewartet wird |
| `by` | bei `changed`: wer geändert hat |
| `detail` | bei `open_points`: was laut Agent fehlt |

Die Knöpfe richten sich nach den Rechten der anfragenden Person. Die Codes führt `packages/shared/src/work-state.ts`.

### Knöpfe und Endpunkte

| Aktion | Aufruf |
| --- | --- |
| `view_run` | Lauf öffnen |
| `cancel` | `POST /api/runs/:id/cancel` |
| `stop` | `POST /api/cards/:id/automation` mit `action: "revoke"` |
| `continue` | `POST /api/cards/:id/automation` mit `action: "continue"`, optional `text` |
| `complete` | `POST /api/cards/:id/automation` mit `action: "complete"`, nach Rückfrage `confirm: true` |
| `let_decide` | `POST /api/cards/:id/automation` mit `action: "let_decide"` |
| `answer` | `POST /api/runs/:id/input` |
| `decide`, `resume_approval` | Freigabe unter `/api/approvals` |
| `confirm_performed`, `confirm_not_performed` | externe Aktion klären (`resolve-external`) |
| `view_pr`, `open_pr`, `view_changes`, `merge` | Pull-Request-Ansicht und `POST /api/cards/:id/pull-request/merge` |

`continue` startet auf demselben Branch und in derselben Sitzung einen weiteren Lauf, auch nach einem Erfolg, und setzt die Zähler zurück. `complete` beendet den Auftrag und schiebt die Karte auf "Erledigt"; ein offener Pull Request bleibt offen.

`POST /api/cards/:id/move` durch den Besitzer wirkt auf den Auftrag: nach "Erledigt" wie `complete` (mit `confirm: true` nach der Rückfrage), nach "Bereit" oder "Umsetzung" wie `continue`, nach "Wartet auf dich", "Blockiert" oder "Ideen" zurückgestellt. "Review" ändert nur die Ansicht.

### Fehlercodes

| Code | Status | Wann |
| --- | --- | --- |
| `automation.confirm_complete` | 409 | Lauf oder Pull Request offen; `details.running`, `details.open_pr` |
| `automation.off` | 409 | `continue` bei ausgeschalteter Automatik |
| `automation.expired` | 409 | `continue` nach Ablauf der Projektregel |
| `automation.merged` | 409 | `continue` nach dem Merge |
| `automation.active` | 409 | `continue`, während ein Lauf offen ist |
| `automation.run_limit` | 409 | Höchstzahl automatischer Läufe seit der letzten Handlung des Besitzers |
| `automation.held` | 409 | automatischer Lauf für eine zurückgestellte Karte |
| `runs.external_unknown` | 409 | zuerst die offene Plugin-Aktion klären |
| `git.merge_rework` | 409 | der Merge ging nicht, der Agent arbeitet nach |

