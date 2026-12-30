import type { TFunction } from 'i18next';

export function intentLabel(t: TFunction, reason: string) {
  return t('orders:reason.' + reason, { defaultValue: t('orders:unknown') });
}

export function badgeTone(reason: string) {
  if (['merged', 'released', 'result_confirmed', 'pr_ready'].includes(reason)) return 'green';
  if (['running', 'queued'].includes(reason)) return 'blue';
  if (
    [
      'failed',
      'checks_failed',
      'cancelled',
      'revoked',
      'tests_failed',
      'release_unhealthy',
    ].includes(reason)
  )
    return 'red';
  return 'amber';
}
