import type { TFunction } from 'i18next';

/** Placeholder the server writes into history when a member is removed (see privacy/members.ts). */
export const DELETED_USER = 'user:deleted';

export const isDeletedUser = (value: string | null | undefined): boolean => value === DELETED_USER;

/** Replaces the placeholder with the localized label, other values pass through unchanged. */
export function displayUser(t: TFunction, value: string): string {
  return isDeletedUser(value) ? t('common:deletedUser') : value;
}
