import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { plugins } from '../schema/plugins.ts';
import { crud } from './crud.ts';

export function pluginRepository(db: Db) {
  const base = crud(db, plugins);
  return {
    ...base,
    findByPluginId: (pluginId: string) => base.findOne(eq(plugins.plugin_id, pluginId)),
  };
}
