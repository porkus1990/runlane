import type { TFunction } from 'i18next';

/** Field names of the engine: `title`, `text`, `status`, ... or `custom:<key>`. */
export function fieldLabel(t: TFunction<'sync'>, field: string): string {
  if (field.startsWith('custom:')) return t('conflicts.fields.custom', { key: field.slice(7) });
  return t(`conflicts.fields.${field}`, { defaultValue: field });
}
