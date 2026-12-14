import { eq } from 'drizzle-orm';
import { DEFAULT_SETTINGS, SETTING_SCHEMAS, type SettingKey } from '@werkbank/shared';
import type { Db } from '../database.ts';
import { settings } from '../schema/settings.ts';
import { crud } from './crud.ts';

export function settingRepository(db: Db) {
  const base = crud(db, settings);
  return {
    ...base,
    findByKey: (key: string) => base.findOne(eq(settings.key, key)),
    /** Stored value of a well-known key, or its default. */
    getValue<K extends SettingKey>(key: K): (typeof DEFAULT_SETTINGS)[K] {
      const row = base.findOne(eq(settings.key, key));
      const parsed = row && SETTING_SCHEMAS[key].safeParse(row.value);
      return (
        parsed?.success ? parsed.data : DEFAULT_SETTINGS[key]
      ) as (typeof DEFAULT_SETTINGS)[K];
    },
    setValue(key: string, value: unknown) {
      return db
        .insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value, updated_at: new Date().toISOString() },
        })
        .returning()
        .get();
    },
  };
}
