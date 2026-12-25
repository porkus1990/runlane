/** Fixed words of the notifications, in the language set for the instance. */
export const HEADLINES = {
  de: {
    approval: 'Freigabe nötig',
    expiring: 'Wartender Lauf läuft bald ab',
    question: 'Rückfrage wartet',
    done: 'Lauf fertig',
    failed: 'Lauf fehlgeschlagen',
    unfinished: 'Es fehlt noch etwas',
  },
  en: {
    approval: 'Approval needed',
    expiring: 'A waiting run expires soon',
    question: 'A question is waiting',
    done: 'Run finished',
    failed: 'Run failed',
    unfinished: 'Something is still open',
  },
} as const;

/** Operator alerts: fixed texts selected by a code, so the delivery log needs no text. */
export const ALERTS = {
  backup_failed: {
    de: {
      title: 'Runlane: Sicherung fehlgeschlagen',
      body: 'Die automatische Sicherung ist fehlgeschlagen.',
    },
    en: { title: 'Runlane: Backup failed', body: 'The automatic backup failed.' },
  },
  backup_hook_failed: {
    de: {
      title: 'Runlane: Sicherungs-Hook fehlgeschlagen',
      body: 'Die Kopie der Sicherung ans Ziel ist fehlgeschlagen.',
    },
    en: {
      title: 'Runlane: Backup hook failed',
      body: 'Copying the backup to its destination failed.',
    },
  },
  sync_failing: {
    de: {
      title: 'Runlane: Abgleich fehlgeschlagen',
      body: 'Ein Abgleich mit einem anderen System schlägt dauerhaft fehl. Details stehen in den Einstellungen.',
    },
    en: {
      title: 'Runlane: Sync failing',
      body: 'A sync with another system keeps failing. See the settings for details.',
    },
  },
} as const;
export type AlertCode = keyof typeof ALERTS;

export const TEST_MESSAGE = {
  de: { title: 'Runlane: Testnachricht', body: 'Benachrichtigungen funktionieren.' },
  en: { title: 'Runlane: Test message', body: 'Notifications work.' },
} as const;
