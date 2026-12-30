/** Every text Runlane writes itself, German and English with the same placeholders. */
import type { CatalogEntry } from './system-text.ts';

export const SYSTEM_CATALOG = {
  'card.missed_time': {
    de: 'Der Termin ist verstrichen. Der Zeitplan wurde beim Wiederherstellen entfernt, damit kein Lauf startet.',
    en: 'The scheduled time has passed. The schedule was removed when restoring, so that no run starts.',
  },
  'review.requested': {
    de: 'Prüfauftrag: {{ref}}',
    en: 'Review task: {{ref}}',
    params: { ref: 'line' },
  },
  'review.not_started': {
    de: 'Automatische Prüfung konnte nicht gestartet werden. Bitte die Projektspalten und Laufgrenzen prüfen.',
    en: 'The automatic review could not be started. Please check the project columns and run limits.',
  },
  'review.needs_restricted_executor': {
    de: 'Für die automatische Prüfung bitte einen Ausführer mit eingeschränkten Werkzeugen wählen.',
    en: 'For the automatic review, please choose an executor with restricted tools.',
  },
  'review.findings': {
    de: 'Prüfung mit {{count}} Befund(en):\n\n{{findings}}',
    en: 'Review with {{count}} finding(s):\n\n{{findings}}',
    params: { count: 'number', findings: 'list' },
  },
  'review.finding': {
    de: '- {{severity}}: {{title}} ({{place}})\n  {{detail}}',
    en: '- {{severity}}: {{title}} ({{place}})\n  {{detail}}',
    params: { severity: 'line', title: 'line', place: 'line', detail: 'text' },
  },
  'review.clean': {
    de: 'Prüfung ohne Befunde.',
    en: 'Review without findings.',
  },
  'review.unstructured': {
    de: 'Prüfung ohne strukturierte Befunde:',
    en: 'Review without structured findings:',
    rest: true,
  },
  'review.no_report': {
    de: 'Prüfung ohne strukturierte Befunde: kein Bericht',
    en: 'Review without structured findings: no report',
  },
  'run.unconfirmed': {
    de: 'Lauf {{attempt}}: Der Agent hat nicht bestätigt, dass die Aufgabe erledigt ist. Bitte prüfen.',
    en: 'Run {{attempt}}: The agent did not confirm that the task is done. Please check.',
    params: { attempt: 'number' },
  },
  'run.follow_ups': {
    de: 'Der Agent hat die Arbeit auf Folgekarten verteilt: {{refs}}. Diese Karte ist erledigt, sobald sie fertig sind.',
    en: 'The agent split the work into follow-up cards: {{refs}}. This card is done as soon as they are.',
    params: { refs: 'line' },
  },
  'run.follow_ups_done': {
    de: 'Alle Folgekarten sind fertig ({{refs}}), damit ist auch diese Karte erledigt.',
    en: 'All follow-up cards are done ({{refs}}), so this card is done as well.',
    params: { refs: 'line' },
  },
  'run.not_completed': {
    de: 'Lauf {{attempt}}: Aufgabe nicht erledigt.',
    en: 'Run {{attempt}}: Task not completed.',
    params: { attempt: 'number' },
    rest: true,
  },
  'run.not_completed_unexplained': {
    de: 'Lauf {{attempt}}: Aufgabe nicht erledigt.\n\nDer Agent hat nicht angegeben, was fehlt.',
    en: 'Run {{attempt}}: Task not completed.\n\nThe agent did not say what is missing.',
    params: { attempt: 'number' },
  },
  'run.failed': {
    de: 'Lauf {{attempt}} ist fehlgeschlagen: {{why}}',
    en: 'Run {{attempt}} failed: {{why}}',
    params: { attempt: 'number', why: 'reason' },
  },
  'criteria.open': {
    de: 'Akzeptanzkriterien nicht alle erfüllt ({{open}} von {{total}}):\n\n{{items}}',
    en: 'Not all acceptance criteria are met ({{open}} of {{total}}):\n\n{{items}}',
    params: { open: 'number', total: 'number', items: 'list' },
  },
  'criteria.item': {
    de: '- {{index}}. {{text}}: {{status}}{{evidence}}',
    en: '- {{index}}. {{text}}: {{status}}{{evidence}}',
    params: { index: 'number', text: 'text', status: 'nested', evidence: 'text' },
  },
  'criteria.not_met': {
    de: 'nicht erfüllt',
    en: 'not met',
  },
  'criteria.unclear': {
    de: 'unklar',
    en: 'unclear',
  },
  'criteria.suggestion': {
    de: 'Vorschlag für Akzeptanzkriterien (nicht übernommen):\n\n{{items}}',
    en: 'Suggested acceptance criteria (not applied):\n\n{{items}}',
    params: { items: 'list' },
  },
  'criteria.suggested': {
    de: '- {{text}}',
    en: '- {{text}}',
    params: { text: 'text' },
  },
  'criteria.none': {
    de: 'Der Lauf hat keine Kriterien vorgeschlagen.',
    en: 'The run did not suggest any criteria.',
  },
  'repair.red_tests': {
    de: 'Tests rot: kein sauberes Ergebnis. {{why}} Bitte prüfen.',
    en: 'Tests are red: no clean result. {{why}} Please check.',
    params: { why: 'nested' },
  },
  'repair.red_ci': {
    de: 'CI rot: kein sauberes Ergebnis. {{why}} Bitte prüfen.',
    en: 'CI is red: no clean result. {{why}} Please check.',
    params: { why: 'nested' },
  },
  'repair.stop_off': {
    de: 'Die automatische Nacharbeit ist ausgeschaltet.',
    en: 'Automatic rework is switched off.',
  },
  'repair.stop_limit': {
    de: 'Die Grenze der automatischen Nacharbeiten ist erreicht.',
    en: 'The limit of automatic reworks is reached.',
  },
  'repair.stop_budget': {
    de: 'Das Budget reicht nicht für eine weitere Nacharbeit.',
    en: 'The budget does not cover another rework.',
  },
  'repair.stop_refused': {
    de: 'Eine automatische Nacharbeit konnte nicht gestartet werden.',
    en: 'An automatic rework could not be started.',
  },
  'repair.started_tests': {
    de: 'Die Tests schlagen fehl. Eine Nacharbeit startet automatisch.',
    en: 'The tests fail. A rework starts automatically.',
  },
  'repair.started_ci': {
    de: 'Die CI ist rot. Eine Nacharbeit startet automatisch.',
    en: 'CI is red. A rework starts automatically.',
  },
  'hint.refused': {
    de: 'Der Hinweis wurde nicht gestartet: {{error}} Er bleibt gespeichert.',
    en: 'The hint was not started: {{error}} It stays saved.',
    params: { error: 'error' },
  },
  'continue.question': {
    de: 'Der Lauf konnte nicht fortgesetzt werden: {{error}} Die Frage ist weiter offen, bitte erneut antworten.',
    en: 'The run could not be continued: {{error}} The question is still open, please answer again.',
    params: { error: 'error' },
  },
  'continue.approval': {
    de: 'Der Lauf konnte nicht fortgesetzt werden: {{error}} Die Freigabe ist wieder offen.',
    en: 'The run could not be continued: {{error}} The approval is open again.',
    params: { error: 'error' },
  },
  'question.unnamed': {
    de: 'Der Agent hat eine Rückfrage.',
    en: 'The agent has a question.',
  },
  'approval.requested': {
    de: 'Freigabe angefordert: {{title}}',
    en: 'Approval requested: {{title}}',
    params: { title: 'line' },
    rest: true,
  },
  'approval.requested_repo': {
    de: 'Freigabe angefordert: Repository „{{name}}“ anlegen',
    en: 'Approval requested: create repository “{{name}}”',
    params: { name: 'line' },
    rest: true,
  },
  'approval.requested_no_plan': {
    de: 'Freigabe angefordert: {{title}}\n\nDer Agent hat keinen Plan formuliert.',
    en: 'Approval requested: {{title}}\n\nThe agent did not write a plan.',
    params: { title: 'line' },
  },
  'approval.requested_repo_no_plan': {
    de: 'Freigabe angefordert: Repository „{{name}}“ anlegen\n\nDer Agent hat keinen Plan formuliert.',
    en: 'Approval requested: create repository “{{name}}”\n\nThe agent did not write a plan.',
    params: { name: 'line' },
  },
  'approval.no_plan': {
    de: 'Der Agent hat keinen Plan formuliert.',
    en: 'The agent did not write a plan.',
  },
  'approval.expired': {
    de: 'Die Freigabe ist abgelaufen. Der Lauf ist pausiert.',
    en: 'The approval has expired. The run is paused.',
  },
  'approval.rejected': {
    de: 'Freigabe abgelehnt.',
    en: 'Approval rejected.',
  },
  'budget.soft_limit': {
    de: 'Weiche Kostengrenze {{usd}} USD aus der Planschätzung. Sie ist nicht garantiert: Der Lauf wird beendet, sobald die gemeldeten Kosten darüber liegen.',
    en: 'Soft cost limit of {{usd}} USD from the plan estimate. It is not guaranteed: the run is ended once the reported costs exceed it.',
    params: { usd: 'line' },
  },
  'usage.limit': {
    de: 'Nutzungsgrenze des Anbieters erreicht.{{when}}{{next}}',
    en: 'Usage limit of the provider reached.{{when}}{{next}}',
    params: { when: 'nested', next: 'nested' },
  },
  'usage.reset': {
    de: ' Zurückgesetzt wird sie am {{time}}.',
    en: ' It resets at {{time}}.',
    params: { time: 'time' },
  },
  'usage.next_automatic': {
    de: ' Der nächste Lauf startet danach von selbst.',
    en: ' The next run starts by itself after that.',
  },
  'usage.next_manual': {
    de: ' Bitte prüfen, ob schon etwas veröffentlicht wurde, und dann erneut starten.',
    en: ' Please check whether something was already published, then start again.',
  },
  'start.incomplete': {
    de: 'Unvollständig: Es fehlt {{missing}}.',
    en: 'Incomplete: {{missing}} missing.',
    params: { missing: 'commas' },
  },
  'start.waiting': {
    de: 'Wartet auf {{refs}}.',
    en: 'Waiting for {{refs}}.',
    params: { refs: 'line' },
  },
  'missing.title': {
    de: 'Titel',
    en: 'title',
  },
  'missing.body': {
    de: 'Text',
    en: 'description',
  },
  'missing.repository': {
    de: 'Repository',
    en: 'repository',
  },
  'missing.project_name': {
    de: 'Projektname (Buchstaben, Ziffern, . _ -)',
    en: 'project name (letters, digits, . _ -)',
  },
  'missing.git_connection': {
    de: 'Git-Verbindung',
    en: 'Git connection',
  },
  'missing.owner': {
    de: 'gültiger Besitzer',
    en: 'valid owner',
  },
  'missing.template': {
    de: 'Vorlagen-Repository (besitzer/name)',
    en: 'template repository (owner/name)',
  },
  'missing.gitlab_template': {
    de: 'andere Vorlage (GitLab kann keine)',
    en: 'different template (GitLab has none)',
  },
  'missing.other': {
    de: '{{name}}',
    en: '{{name}}',
    params: { name: 'line' },
  },
  'release.rollback_verified': {
    de: 'Rücknahme auf Revision {{revision}} geprüft.',
    en: 'Rollback to revision {{revision}} verified.',
    params: { revision: 'line' },
  },
  'schedule.no_column': {
    de: 'Termin erreicht, aber keine Spalte startet Läufe für diesen Kartentyp.',
    en: 'Scheduled time reached, but no column starts runs for this type of card.',
  },
  'start.refused': {
    de: 'Kein Lauf gestartet: {{error}}',
    en: 'No run started: {{error}}',
    params: { error: 'error' },
  },
  'schedule.missed': {
    de: 'Termin {{time}} verpasst und nicht nachgeholt.',
    en: 'Scheduled time {{time}} missed and not made up for.',
    params: { time: 'line' },
  },
  'schedule.busy': {
    de: 'Termin übersprungen: Für diese Karte läuft schon ein Lauf.',
    en: 'Scheduled time skipped: a run is already active for this card.',
  },
  'pr.opened': {
    de: 'Pull Request #{{number}} geöffnet: {{url}}',
    en: 'Pull request #{{number}} opened: {{url}}',
    params: { number: 'number', url: 'url' },
  },
  'bulk.held': {
    de: 'Die erwarteten Karten wurden per Sammelaktion erledigt; dabei startet kein Lauf. Starte ihn bei Bedarf selbst.',
    en: 'The cards this one waited for were finished by a bulk action, which starts no run. Start it yourself if needed.',
  },
  'sync.status_replaced': {
    de: 'Runlane gewinnt beim Status: „{{status}}“ aus der Quelle wurde ersetzt.',
    en: 'Runlane wins on the status: “{{status}}” from the source was replaced.',
    params: { status: 'line' },
  },
  'sync.start_withdrawn': {
    de: 'Titel oder Text aus der Quelle wurde übernommen. Der wartende Start wurde zurückgenommen.',
    en: 'The title or text from the source was taken over. The waiting start was withdrawn.',
  },
  'sync.held': {
    de: 'Die erwarteten Karten wurden durch Übernehmen aus der Quelle erledigt; dabei startet kein Lauf. Starte ihn bei Bedarf selbst.',
    en: 'The cards this one waited for were finished by taking over from the source, which starts no run. Start it yourself if needed.',
  },
  'issue.start_withdrawn': {
    de: 'Der Issue-Text wurde auf GitHub geändert. Der wartende Start wurde zurückgenommen.',
    en: 'The issue text was changed on GitHub. The waiting start was withdrawn.',
  },
  'issue.comment': {
    de: '@{{author}} auf GitHub:',
    en: '@{{author}} on GitHub:',
    params: { author: 'line' },
    rest: true,
    bold: true,
  },
  'cloud.protection_unknown': {
    de: 'Der Branch-Schutz von „{{branch}}“ konnte nicht geprüft werden.',
    en: 'The branch protection of “{{branch}}” could not be checked.',
    params: { branch: 'line' },
  },
  'cloud.unprotected': {
    de: '„{{branch}}“ in {{repo}} hat keinen Branch-Schutz. In der Cloud greifen die Sperren des Runners nicht: Bitte bei GitHub eine Regel anlegen, die Pull Requests verlangt.',
    en: '“{{branch}}” in {{repo}} has no branch protection. The locks of the runner do not apply in the cloud: please add a rule on GitHub that requires pull requests.',
    params: { branch: 'line', repo: 'line' },
  },
  'pr.merged': {
    de: 'Pull Request #{{number}} wurde gemergt.',
    en: 'Pull request #{{number}} was merged.',
    params: { number: 'number' },
  },
  'pr.closed': {
    de: 'Pull Request #{{number}} wurde ohne Merge geschlossen.',
    en: 'Pull request #{{number}} was closed without merging.',
    params: { number: 'number' },
  },
  'project.repo_created': {
    de: 'Repository {{repo}} angelegt: {{url}}',
    en: 'Repository {{repo}} created: {{url}}',
    params: { repo: 'line', url: 'url' },
  },
  'project.board_created': {
    de: 'Board angelegt: {{path}}',
    en: 'Board created: {{path}}',
    params: { path: 'line' },
  },
  'parked.expired': {
    de: 'Lauf {{attempt}} wurde beendet: Es kam keine Antwort oder Entscheidung innerhalb von {{days}} Tagen. Die Karte kann neu gestartet werden.',
    en: 'Run {{attempt}} was ended: no answer or decision came within {{days}} days. The card can be started again.',
    params: { attempt: 'number', days: 'number' },
  },
  'parked.warning': {
    de: 'Lauf {{attempt}} wartet noch auf eine Antwort oder Entscheidung und läuft in etwa einem Tag ab.',
    en: 'Run {{attempt}} is still waiting for an answer or a decision and expires in about a day.',
    params: { attempt: 'number' },
  },
  'incident.resolved': {
    de: 'Entwarnung / Resolved · {{time}}',
    en: 'Resolved · {{time}}',
    params: { time: 'time' },
  },
  'result.finished': {
    de: 'Fertig.',
    en: 'Done.',
  },
  'result.nothing_changed': {
    de: 'Der Agent hat nichts geändert.',
    en: 'The agent did not change anything.',
  },
  'result.changes_on_branch': {
    de: 'Änderungen auf dem Branch {{branch}}.',
    en: 'Changes on branch {{branch}}.',
    params: { branch: 'line' },
  },
  'point.tests_failed': {
    de: 'Die Tests sind fehlgeschlagen.',
    en: 'The tests failed.',
  },
  'point.tests_no_shell': {
    de: 'Tests nicht ausgeführt: Der Lauf hatte keine Shell (Schutz von Zugangsdaten).',
    en: 'Tests not run: the run had no shell (protection of credentials).',
  },
  'point.publish_no_shell': {
    de: 'Tests und Veröffentlichung übersprungen: Der Lauf hatte keine Shell.',
    en: 'Tests and publishing skipped: the run had no shell.',
  },
  'log.connection_lost': {
    de: 'Verbindung verloren. Warten bis {{until}}.',
    en: 'Connection lost. Waiting until {{until}}.',
    params: { until: 'time' },
  },
  'log.connection_back': {
    de: 'Verbindung wieder da.',
    en: 'Connection restored.',
  },
  'log.parked_warning': {
    de: 'Dieser wartende Lauf läuft in etwa einem Tag ab.',
    en: 'This waiting run expires in about a day.',
  },
  'log.not_ready': {
    de: 'Es fehlt {{missing}}.',
    en: 'Missing: {{missing}}.',
    params: { missing: 'commas' },
  },
  'log.cost_warning': {
    de: 'Die Kosten nähern sich der Grenze.',
    en: 'The costs are approaching the limit.',
  },
  'log.cost_incident': {
    de: 'Die Kosten liegen über der zugesagten Grenze.',
    en: 'The costs exceed the agreed limit.',
  },
  'log.limit_cost': {
    de: 'Kostenlimit des Laufs überschritten ({{spent}} von {{limit}} USD).',
    en: 'Cost limit of the run exceeded ({{spent}} of {{limit}} USD).',
    params: { spent: 'line', limit: 'line' },
  },
  'log.limit_tokens': {
    de: 'Token-Limit des Laufs überschritten ({{used}} von {{limit}}).',
    en: 'Token limit of the run exceeded ({{used}} of {{limit}}).',
    params: { used: 'number', limit: 'number' },
  },
  'log.limit_turns': {
    de: 'Schrittlimit des Laufs überschritten ({{used}} von {{limit}}).',
    en: 'Turn limit of the run exceeded ({{used}} of {{limit}}).',
    params: { used: 'number', limit: 'number' },
  },
  'log.limit_project': {
    de: 'Tagesbudget des Projekts überschritten ({{spent}} von {{limit}} USD).',
    en: 'Daily budget of the project exceeded ({{spent}} of {{limit}} USD).',
    params: { spent: 'line', limit: 'line' },
  },
  'log.limit_day': {
    de: 'Tagesbudget überschritten ({{spent}} von {{limit}} USD).',
    en: 'Daily budget exceeded ({{spent}} of {{limit}} USD).',
    params: { spent: 'line', limit: 'line' },
  },
  'log.plugin_unavailable': {
    de: 'Plugin {{id}} ist nicht installiert, nicht aktiv oder hat keine Werkzeuge.',
    en: 'Plugin {{id}} is not installed, not active or has no tools.',
    params: { id: 'line' },
  },
  'log.plugin_not_released': {
    de: '{{tool}}: vom Besitzer nicht für dieses Projekt freigegeben. / not released for this project by the owner.',
    en: '{{tool}}: not released for this project by the owner.',
    params: { tool: 'line' },
  },
  'log.plugin_google': {
    de: '{{tool}}: Google-Berechtigung fehlt. / Google permission is missing.',
    en: '{{tool}}: Google permission is missing.',
    params: { tool: 'line' },
  },
  'log.plugin_error': {
    de: 'Plugin {{id}}: {{message}}',
    en: 'Plugin {{id}}: {{message}}',
    params: { id: 'line', message: 'text' },
  },
  'log.repo_create_failed': {
    de: 'Repository nicht angelegt: {{message}}',
    en: 'Repository not created: {{message}}',
    params: { message: 'text' },
  },
  'log.repository_changed': {
    de: 'Repository hat sich geändert. Bitte neu starten.',
    en: 'The repository has changed. Please start again.',
  },
  'log.pr_open_failed': {
    de: 'Branch {{branch}} ist gepusht, der Pull Request ließ sich nicht öffnen: {{message}}',
    en: 'Branch {{branch}} is pushed, but the pull request could not be opened: {{message}}',
    params: { branch: 'line', message: 'text' },
  },
  'log.time_limit': {
    de: 'Zeitlimit erreicht',
    en: 'Time limit reached',
  },
  'log.cloud_github_only': {
    de: 'Cloud-Läufe brauchen ein GitHub-Repository am Projekt.',
    en: 'Cloud runs need a GitHub repository on the project.',
  },
  'log.cloud_no_connection': {
    de: 'Keine GitHub-Verbindung für dieses Repository.',
    en: 'No GitHub connection for this repository.',
  },
  'log.cloud_prompt_too_long': {
    de: 'Der Auftrag ist mit {{length}} Zeichen zu lang für GitHub (höchstens {{max}}).',
    en: 'With {{length}} characters the assignment is too long for GitHub (at most {{max}}).',
    params: { length: 'number', max: 'number' },
  },
  'log.cloud_bad_model': {
    de: 'Ungültiger Modellname.',
    en: 'Invalid model name.',
  },
  'log.cloud_no_workflow': {
    de: 'Im Repository fehlt .github/workflows/{{file}} (Anleitung: Einstellungen, Cloud-Ausführung).',
    en: 'The repository lacks .github/workflows/{{file}} (instructions: Settings, cloud execution).',
    params: { file: 'line' },
  },
  'log.cloud_old_workflow': {
    de: 'Dieser Lauf darf keine Shell bekommen, aber .github/workflows/{{file}} ist zu alt dafür. Bitte die aktuelle Vorlage aus den Einstellungen (Cloud-Ausführung) übernehmen.',
    en: 'This run must not get a shell, but .github/workflows/{{file}} is too old for that. Please take the current template from the settings (cloud execution).',
    params: { file: 'line' },
  },
  'log.cloud_step_done': {
    de: '{{step}}: fertig',
    en: '{{step}}: done',
    params: { step: 'line' },
  },
  'log.cloud_step': {
    de: '{{step}}: {{result}}',
    en: '{{step}}: {{result}}',
    params: { step: 'line', result: 'line' },
  },
  'log.cloud_restarted': {
    de: 'Runlane wurde neu gestartet, der Lauf bei GitHub wird weiter beobachtet.',
    en: 'Runlane was restarted, the run on GitHub is still being watched.',
  },
  'log.cloud_no_plugins': {
    de: 'Plugin-Werkzeuge gibt es bei Cloud-Läufen nicht.',
    en: 'Cloud runs have no plugin tools.',
  },
  'log.cloud_started': {
    de: 'GitHub-Actions-Lauf gestartet: {{url}}',
    en: 'GitHub Actions run started: {{url}}',
    params: { url: 'url' },
  },
  'log.cloud_result_unreadable': {
    de: 'Ergebnis nicht lesbar: {{message}}',
    en: 'Result not readable: {{message}}',
    params: { message: 'text' },
  },
  'log.outbox_failed': {
    de: 'Der Ausgangspuffer des Runners ist nicht beschreibbar ({{message}}). Der Lauf wird beendet.',
    en: 'The outbox of the runner cannot be written ({{message}}). The run is being ended.',
    params: { message: 'text' },
  },
  'log.event_cap': {
    de: 'Obergrenze erreicht ({{events}} Ereignisse bzw. {{mib}} MiB je Lauf): weitere Ausgabe wird zusammengefasst.',
    en: 'Upper limit reached ({{events}} events or {{mib}} MiB per run): further output is summarised.',
    params: { events: 'number', mib: 'number' },
  },
  'log.events_omitted': {
    de: '{{count}} Ereignisse ausgelassen.',
    en: '{{count}} events omitted.',
    params: { count: 'number' },
  },
  'log.repository_tools': {
    de: 'Repository {{name}} · {{tools}}',
    en: 'Repository {{name}} · {{tools}}',
    params: { name: 'line', tools: 'line' },
  },
  'log.tools_missing': {
    de: 'Nicht im Runner gefunden: {{tools}}',
    en: 'Not found on the runner: {{tools}}',
    params: { tools: 'line' },
  },
  'log.tools_required': {
    de: 'Fehlende Werkzeuge im Runner: {{tools}}',
    en: 'Required tools are missing on the runner: {{tools}}',
    params: { tools: 'line' },
  },
  'log.merge_unresolved': {
    de: 'Die Konflikte mit dem Zielbranch sind nicht gelöst: nichts veröffentlicht. Der Stand liegt auf einem Branch „runlane-rescue/…“.',
    en: 'The conflicts with the target branch are not resolved: nothing published. The work is on a “runlane-rescue/…” branch.',
  },
  'log.cancel_pending': {
    de: 'cancel_pending: Der Agent-Prozess (Gruppe {{group}}) läuft noch; der Runner beendet ihn mit SIGKILL und meldet den Abbruch erst, wenn er weg ist.',
    en: 'cancel_pending: the agent process (group {{group}}) is still running; the runner ends it with SIGKILL and reports the cancel only once it is gone.',
    params: { group: 'number' },
  },
  'log.cancel_failed': {
    de: 'cancel_failed: Der Agent-Prozess (Gruppe {{group}}) ist nach dem Abbruch nicht verschwunden. Der Arbeitsordner bleibt gesperrt; Prozess von Hand beenden.',
    en: 'cancel_failed: the agent process (group {{group}}) did not disappear after the cancel. The work folder stays locked; end the process by hand.',
    params: { group: 'number' },
  },
  'log.setup': {
    de: 'Einrichtung: {{command}}',
    en: 'Setup: {{command}}',
    params: { command: 'line' },
  },
  'log.setup_failed': {
    de: 'Einrichtung fehlgeschlagen (Code {{code}}):\n{{output}}',
    en: 'Setup failed (code {{code}}):\n{{output}}',
    params: { code: 'line', output: 'text' },
  },
  'log.attachments_need_repo': {
    de: 'Anhänge werden nur Läufen mit Repository mitgegeben.',
    en: 'Attachments are only handed to runs with a repository.',
  },
  'log.attachments_staged': {
    de: '{{count}} Anhänge im Arbeitsordner.',
    en: '{{count}} attachments in the work folder.',
    params: { count: 'number' },
  },
  'log.attachment_missing': {
    de: 'Anhang „{{name}}“ fehlt: {{message}}',
    en: 'Attachment “{{name}}” is missing: {{message}}',
    params: { name: 'line', message: 'text' },
  },
  'log.checksum': {
    de: 'Die Prüfsumme stimmt nicht.',
    en: 'The checksum does not match.',
  },
  'log.no_connection': {
    de: 'Keine Verbindung.',
    en: 'No connection.',
  },
  'log.executor_unknown': {
    de: 'Executor „{{executor}}“ gibt es hier nicht.',
    en: 'There is no executor “{{executor}}” here.',
    params: { executor: 'line' },
  },
  'log.login_missing': {
    de: 'Anmeldung im Runner fehlt: {{executor}}',
    en: 'Sign-in is missing on the runner: {{executor}}',
    params: { executor: 'line' },
  },
  'log.shell_lock_missing': {
    de: 'Shell-Sperre im Auftrag fehlt.',
    en: 'The assignment lacks the shell lock.',
  },
  'log.cannot_restrict': {
    de: 'Executor „{{executor}}“ kann die Werkzeuge nicht beschränken und darf diesen Lauf nicht starten.',
    en: 'Executor “{{executor}}” cannot restrict the tools and must not start this run.',
    params: { executor: 'line' },
  },
  'log.no_repository': {
    de: 'Für diese Karte ist kein Repository hinterlegt.',
    en: 'No repository is set for this card.',
  },
  'log.repository_mismatch': {
    de: 'Das Repository passt nicht zur Karte.',
    en: 'The repository does not match the card.',
  },
  'log.github_app_denied': {
    de: 'GitHub-App-Zugriff verweigert. Prüfe die Repository-Freigabe und App-Rechte.',
    en: 'GitHub App access denied. Check the repository release and the app permissions.',
  },
  'log.github_app_unreachable': {
    de: 'Der GitHub-App-Zugang für den Lauf ist nicht erreichbar.',
    en: 'The GitHub App access for the run is not reachable.',
  },
  'log.github_app_missing': {
    de: 'GitHub-App-Zugang fehlt.',
    en: 'GitHub App access is missing.',
  },
  'log.disk_quota': {
    de: 'Der Datenordner des Runners belegt {{used}} MB, erlaubt sind {{max}} MB (RUNLANE_RUNNER_MAX_GB). Es gibt nichts mehr, was der Runner entfernen darf.',
    en: 'The data folder of the runner uses {{used}} MB, {{max}} MB are allowed (RUNLANE_RUNNER_MAX_GB). There is nothing left the runner may remove.',
    params: { used: 'number', max: 'number' },
  },
  'log.disk_free': {
    de: 'Auf dem Datenträger des Runners sind nur {{free}} MB frei, verlangt sind {{min}} MB (RUNLANE_RUNNER_MIN_FREE_MB). Es gibt nichts mehr, was der Runner entfernen darf.',
    en: 'Only {{free}} MB are free on the disk of the runner, {{min}} MB are required (RUNLANE_RUNNER_MIN_FREE_MB). There is nothing left the runner may remove.',
    params: { free: 'number', min: 'number' },
  },
  'log.worktree_busy': {
    de: 'Der Arbeitsordner {{name}} wird schon von Lauf {{run}} (Prozess {{pid}}) benutzt.',
    en: 'The work folder {{name}} is already used by run {{run}} (process {{pid}}).',
    params: { name: 'line', run: 'line', pid: 'number' },
  },
  'log.local_outside': {
    de: 'Das lokale Repository muss im freigegebenen Projektordner des Runners liegen.',
    en: 'The local repository must be inside the released project folder of the runner.',
  },
  'log.workdir_exists': {
    de: 'Der Arbeitsordner {{path}} existiert bereits.',
    en: 'The work folder {{path}} already exists.',
    params: { path: 'line' },
  },
  'log.git_failed': {
    de: 'git {{command}} fehlgeschlagen: {{output}}',
    en: 'git {{command}} failed: {{output}}',
    params: { command: 'line', output: 'text' },
  },
  'log.default_branch_missing': {
    de: 'Branch „{{branch}}“ fehlt im Repository.',
    en: 'Branch “{{branch}}” is missing in the repository.',
    params: { branch: 'line' },
  },
  'log.never_on_default': {
    de: 'Läufe arbeiten nie direkt auf dem Standard-Branch.',
    en: 'Runs never work directly on the default branch.',
  },
  'log.commit_missing': {
    de: 'Der zu prüfende Commit {{commit}} fehlt im Repository.',
    en: 'The commit to review, {{commit}}, is missing in the repository.',
    params: { commit: 'line' },
  },
  'log.branch_busy': {
    de: 'Branch „{{branch}}“ wird gerade benutzt.',
    en: 'Branch “{{branch}}” is in use.',
    params: { branch: 'line' },
  },
  'log.local_path_missing': {
    de: 'Lokaler Pfad {{path}} fehlt.',
    en: 'The local path {{path}} is missing.',
    params: { path: 'line' },
  },
  'log.linked_git_dirs': {
    de: 'Verknüpfte Git-Verzeichnisse sind für diesen Runner nicht freigegeben.',
    en: 'Linked Git directories are not released for this runner.',
  },
  'log.repository_access': {
    de: 'Für dieses {{provider}}-Repository wird ein lokaler Pfad oder eine Verbindung benötigt.',
    en: 'This {{provider}} repository needs a local path or a connection.',
    params: { provider: 'line' },
  },
  'log.repository_url': {
    de: 'Ungültige Repository-Adresse.',
    en: 'Invalid repository address.',
  },
  'log.foreign_folder': {
    de: 'Der Ordner {{path}} gehört nicht zum Runner und bleibt unangetastet.',
    en: 'The folder {{path}} does not belong to the runner and stays untouched.',
    params: { path: 'line' },
  },
  'log.not_completed_kept': {
    de: 'Aufgabe nicht erledigt: nichts gepusht, kein Pull Request. Der Stand liegt auf „{{branch}}“.',
    en: 'Task not completed: nothing pushed, no pull request. The work is on “{{branch}}”.',
    params: { branch: 'line' },
  },
  'log.nothing_created': {
    de: 'Der Agent hat nichts angelegt.',
    en: 'The agent did not create anything.',
  },
  'log.first_commit_pushed': {
    de: 'Erster Commit auf „{{branch}}“ gepusht.',
    en: 'First commit pushed to “{{branch}}”.',
    params: { branch: 'line' },
  },
  'log.diff_upload_failed': {
    de: 'Änderungen nicht übertragen: {{message}}',
    en: 'Changes not uploaded: {{message}}',
    params: { message: 'text' },
  },
  'log.tests_failed': {
    de: 'Die Tests sind fehlgeschlagen.',
    en: 'The tests failed.',
  },
  'log.no_changes': {
    de: 'Keine Änderungen, es wird nichts gepusht.',
    en: 'No changes, nothing is pushed.',
  },
  'log.branch_changed_in_tests': {
    de: 'Der Branch wurde während des Tests geändert.',
    en: 'The branch was changed while the tests ran.',
  },
  'log.result_on_branch': {
    de: 'Ergebnis liegt auf dem Branch „{{branch}}“ (nicht gepusht).',
    en: 'The result is on branch “{{branch}}” (not pushed).',
    params: { branch: 'line' },
  },
  'log.token_missing': {
    de: 'Für dieses Repository fehlt ein Token (Verbindung).',
    en: 'A token (connection) is missing for this repository.',
  },
  'log.branch_pushed': {
    de: 'Branch „{{branch}}“ gepusht.',
    en: 'Branch “{{branch}}” pushed.',
    params: { branch: 'line' },
  },
  'log.local_result': {
    de: 'Lokales Ergebnis:\n{{stat}}',
    en: 'Local result:\n{{stat}}',
    params: { stat: 'text' },
  },
  'log.pull_request': {
    de: 'Pull Request #{{number}}: {{url}}',
    en: 'Pull request #{{number}}: {{url}}',
    params: { number: 'number', url: 'url' },
  },
  'log.tests': {
    de: 'Tests: {{command}}',
    en: 'Tests: {{command}}',
    params: { command: 'line' },
  },
  'log.remote_not_empty': {
    de: 'Das Repository ist nicht mehr leer, der erste Commit wird nicht gepusht.',
    en: 'The repository is no longer empty, the first commit is not pushed.',
  },
  'log.branch_switched': {
    de: 'Der Agent hat den Branch gewechselt ({{current}} statt {{branch}}).',
    en: 'The agent switched the branch ({{current}} instead of {{branch}}).',
    params: { current: 'line', branch: 'line' },
  },
  'log.never_push_default': {
    de: 'Auf den Standard-Branch wird nie gepusht.',
    en: 'Nothing is ever pushed to the default branch.',
  },
  'log.project_placed': {
    de: 'Projekt liegt in {{path}}.',
    en: 'The project is in {{path}}.',
    params: { path: 'line' },
  },
  'log.hook_done': {
    de: 'Hook „{{name}}“ ausgeführt.',
    en: 'Hook “{{name}}” executed.',
    params: { name: 'line' },
  },
  'log.hooks_invalid': {
    de: '{{file}} ist ungültig: {{message}}',
    en: '{{file}} is invalid: {{message}}',
    params: { file: 'line', message: 'text' },
  },
  'log.place_outside': {
    de: 'Der gewünschte Ort liegt nicht unter projects_root des Runners.',
    en: 'The requested place is not below projects_root of the runner.',
  },
  'log.folder_not_empty': {
    de: 'Der Ordner {{path}} ist nicht leer, es wird nichts geklont.',
    en: 'The folder {{path}} is not empty, nothing is cloned.',
    params: { path: 'line' },
  },
  'log.clone_failed': {
    de: 'Klonen nach {{path}} fehlgeschlagen: {{message}}',
    en: 'Cloning to {{path}} failed: {{message}}',
    params: { path: 'line', message: 'text' },
  },
  'log.hook_no_folder': {
    de: 'Hook „{{name}}“ übersprungen: Es gibt keinen Projektordner.',
    en: 'Hook “{{name}}” skipped: there is no project folder.',
    params: { name: 'line' },
  },
  'log.hook_failed_code': {
    de: 'Hook „{{name}}“ fehlgeschlagen (Code {{code}}): {{output}}',
    en: 'Hook “{{name}}” failed (code {{code}}): {{output}}',
    params: { name: 'line', code: 'line', output: 'text' },
  },
  'log.hook_failed': {
    de: 'Hook „{{name}}“ fehlgeschlagen: {{message}}',
    en: 'Hook “{{name}}” failed: {{message}}',
    params: { name: 'line', message: 'text' },
  },
  'log.terminal_visible': {
    de: 'Im Terminal sichtbar: {{place}}.',
    en: 'Visible in the terminal: {{place}}.',
    params: { place: 'line' },
  },
  'log.terminal_visible_open': {
    de: 'Im Terminal sichtbar: {{place}}. Öffnen: {{command}}',
    en: 'Visible in the terminal: {{place}}. Open: {{command}}',
    params: { place: 'line', command: 'line' },
  },
  'log.terminal_no_cost': {
    de: 'Sichtbare Ausführung misst keine Kosten; das Kostenlimit greift nicht.',
    en: 'Visible execution measures no costs; the cost limit does not apply.',
  },
  'log.claude_interactive': {
    de: 'Claude Code interaktiv, Modell {{model}}',
    en: 'Claude Code interactive, model {{model}}',
    params: { model: 'line' },
  },
  'log.tool_denied': {
    de: 'Werkzeug {{tool}} wurde abgelehnt.',
    en: 'Tool {{tool}} was denied.',
    params: { tool: 'line' },
  },
  'log.trust_dialog': {
    de: 'Claude Code fragt, ob diesem Ordner vertraut wird. Bitte im Terminal „Yes“ wählen (vorausgewählt ist „No“).',
    en: 'Claude Code asks whether this folder is trusted. Please choose “Yes” in the terminal (“No” is preselected).',
  },
  'log.wait_agent_question': {
    de: 'Rückfrage des Agents',
    en: 'The agent has a question',
  },
  'log.wait_taken_over': {
    de: 'Übernommen: wartet auf deine Eingabe',
    en: 'Taken over: waiting for your input',
  },
  'log.wait_interrupted': {
    de: 'Im Terminal unterbrochen',
    en: 'Interrupted in the terminal',
  },
  'log.wait_trust': {
    de: 'Vertrauens-Dialog im Terminal',
    en: 'Trust dialog in the terminal',
  },
  'log.session_cost_unsaved': {
    de: 'Kostenstand der Sitzung konnte nicht gespeichert werden.',
    en: 'The cost of the session could not be saved.',
  },
  'log.session_cost_unknown': {
    de: 'Früherer Kostenstand unbekannt: Kosten gelten für die ganze Sitzung.',
    en: 'Earlier cost unknown: the costs apply to the whole session.',
  },
  'log.api_error': {
    de: 'API-Fehler: {{error}}',
    en: 'API error: {{error}}',
    params: { error: 'line' },
  },
  'log.terminal_closed': {
    de: 'Das Terminal-Fenster wurde geschlossen.',
    en: 'The terminal window was closed.',
  },
  'log.claude_exited': {
    de: 'Claude Code wurde beendet (Code {{code}}).',
    en: 'Claude Code was ended (code {{code}}).',
    params: { code: 'line' },
  },
  'log.not_trusted': {
    de: 'Dem Ordner wurde im Terminal nicht vertraut.',
    en: 'The folder was not trusted in the terminal.',
  },
  'log.terminal_start_failed': {
    de: 'Claude Code startet im Terminal nicht.',
    en: 'Claude Code does not start in the terminal.',
  },
  'log.terminal_start_error': {
    de: 'Claude Code startet im Terminal nicht: {{message}}',
    en: 'Claude Code does not start in the terminal: {{message}}',
    params: { message: 'text' },
  },
  'log.no_session': {
    de: 'Keine Sitzung gestartet.\n{{screen}}',
    en: 'No session started.\n{{screen}}',
    params: { screen: 'text' },
  },
  'log.input_needs_trust': {
    de: 'Eingabe nicht gesendet: bitte zuerst im Terminal bestätigen.',
    en: 'Input not sent: please confirm in the terminal first.',
  },
  'log.input_failed': {
    de: 'Eingabe nicht gesendet: {{message}}',
    en: 'Input not sent: {{message}}',
    params: { message: 'text' },
  },
  'log.taken_over': {
    de: 'Lauf übernommen.',
    en: 'Run taken over.',
  },
  'log.released': {
    de: 'Lauf zurückgegeben.',
    en: 'Run handed back.',
  },
  'log.no_terminal_display': {
    de: 'Darstellung „{{display}}“ kennt Claude Code hier nicht. Der Lauf läuft ohne Terminal.',
    en: 'Claude Code does not know the display “{{display}}” here. The run works without a terminal.',
    params: { display: 'line' },
  },
  'log.no_terminal_host': {
    de: '{{display}} ist auf diesem Runner nicht erreichbar. Der Lauf läuft ohne Terminal.',
    en: '{{display}} is not reachable on this runner. The run works without a terminal.',
    params: { display: 'line' },
  },
  'log.no_terminal_pty': {
    de: 'Für das Web-Terminal fehlt auf diesem Runner das Paket @lydell/node-pty. Der Lauf läuft ohne Terminal.',
    en: 'The package @lydell/node-pty for the web terminal is missing on this runner. The run works without a terminal.',
  },
  'log.api_key_billing': {
    de: 'Abrechnung über API-Key ({{source}}).',
    en: 'Billing by API key ({{source}}).',
    params: { source: 'line' },
  },
  'log.claude_no_result': {
    de: 'Claude Code endete ohne Ergebnis (Code {{code}}). {{stderr}}',
    en: 'Claude Code ended without a result (code {{code}}). {{stderr}}',
    params: { code: 'line', stderr: 'text' },
  },
  'log.sdk_no_result': {
    de: 'Das Agent SDK endete ohne Ergebnis. {{detail}}',
    en: 'The Agent SDK ended without a result. {{detail}}',
    params: { detail: 'text' },
  },
  'log.sdk_cost_unsaved': {
    de: 'Kostenstand konnte nicht gespeichert werden.',
    en: 'The cost could not be saved.',
  },
  'log.sdk_no_input': {
    de: 'Eingaben während eines Laufs nimmt „agent-sdk“ nicht an.',
    en: '“agent-sdk” takes no input during a run.',
  },
  'log.headless_no_input': {
    de: 'Eingaben während eines Laufs nimmt Claude Code (kopflos) nicht an.',
    en: 'Claude Code (headless) takes no input during a run.',
  },
  'log.claude_version': {
    de: 'Claude Code {{version}}, Modell {{model}}',
    en: 'Claude Code {{version}}, model {{model}}',
    params: { version: 'line', model: 'line' },
  },
  'log.mcp_failed': {
    de: 'MCP-Server „{{name}}“ startet nicht.',
    en: 'MCP server “{{name}}” does not start.',
    params: { name: 'line' },
  },
  'log.rate_limit': {
    de: 'Nutzungsgrenze: {{status}} ({{type}})',
    en: 'Usage limit: {{status}} ({{type}})',
    params: { status: 'line', type: 'line' },
  },
  'log.template_no_mcp': {
    de: '{{label}} unterstützt keine MCP-Werkzeuge; sie fehlen in diesem Lauf.',
    en: '{{label}} does not support MCP tools; this run has none.',
    params: { label: 'line' },
  },
  'log.template_no_cost': {
    de: '{{label}} meldet keine Kosten; das Kostenlimit greift nicht, nur das Zeitlimit von {{minutes}} min.',
    en: '{{label}} reports no costs; the cost limit does not apply, only the time limit of {{minutes}} min.',
    params: { label: 'line', minutes: 'number' },
  },
  'log.template_no_resume': {
    de: '{{label}} kann Sitzungen nicht fortsetzen; neuer Anfang.',
    en: '{{label}} cannot resume sessions; starting over.',
    params: { label: 'line' },
  },
  'log.template_line_dropped': {
    de: 'Überlange Ausgabezeile verworfen.',
    en: 'Overlong output line dropped.',
  },
  'log.template_cleanup_failed': {
    de: 'Aufräumen fehlgeschlagen: {{message}}',
    en: 'Cleanup failed: {{message}}',
    params: { message: 'text' },
  },
  'log.template_no_input': {
    de: '{{label}} nimmt während des Laufs keine Eingabe an; bitte „Nachbessern“ nutzen.',
    en: '{{label}} takes no input during a run; please use “Rework”.',
    params: { label: 'line' },
  },
  'log.template_not_released': {
    de: '{{label}} arbeitet ohne Sandbox und ohne Rückfragen. Das ist auf diesem Runner nicht freigegeben. Wer das Risiko annimmt, startet Server bzw. Runner mit {{variable}}=1.',
    en: '{{label}} works without a sandbox and without asking. This is not released on this runner. To accept the risk, start the server or runner with {{variable}}=1.',
    params: { label: 'line', variable: 'line' },
  },
  'log.template_value': {
    de: 'Ungültiger Wert: {{value}}',
    en: 'Invalid value: {{value}}',
    params: { value: 'line' },
  },
} as const satisfies Record<string, CatalogEntry>;
