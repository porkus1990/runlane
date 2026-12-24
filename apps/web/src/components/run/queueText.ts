import type { TFunction } from 'i18next';
import type { WorkCard } from '@runlane/shared/workspace';

/** Why a queued card still waits, with the card in the way where the server names one. */
export function queueText(
  t: TFunction,
  { queueReason, queueBlocker }: Pick<WorkCard, 'queueReason' | 'queueBlocker'>,
): string {
  return queueReason === 'project_limit' && queueBlocker
    ? t('workspace:projectLimitWait', { ...queueBlocker })
    : t('workspace:queue.' + queueReason);
}
