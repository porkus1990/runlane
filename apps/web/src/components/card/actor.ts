import type { TFunction } from 'i18next';
import { isDeletedUser } from '../../lib/deleted-user.ts';

/** `user:<id>`, `token:<id>`, `agent:<id>` or `system`; there is one user, so the type is enough. */
export const actorName = (t: TFunction<'card'>, actor: string): string =>
  isDeletedUser(actor)
    ? t('common:deletedUser')
    : t(`actor.${actor.split(':')[0]}`, { defaultValue: t('interface:unknownActor') });

export { formatDateTime as formatTime } from '../../i18n/format.ts';
