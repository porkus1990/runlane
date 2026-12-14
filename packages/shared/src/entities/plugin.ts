import { z } from 'zod';
import { baseShape, jsonRecordSchema } from '../common.ts';

export const PLUGIN_SOURCES = ['builtin', 'local-path', 'npm', 'git'] as const;

/** Installation record of a plugin; the manifest lives in `plugin-manifest.ts`. */
export const pluginSchema = z.object({
  ...baseShape,
  plugin_id: z.string().min(1),
  version: z.string(),
  source: z.enum(PLUGIN_SOURCES),
  /** Path, package name or git URL pinned to a commit. */
  location: z.string().nullable(),
  enabled: z.boolean(),
  config: jsonRecordSchema,
  granted_permissions: z.array(z.string()),
});
export type Plugin = z.infer<typeof pluginSchema>;
