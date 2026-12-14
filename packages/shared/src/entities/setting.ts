import { z } from 'zod';
import { baseShape } from '../common.ts';

export const settingSchema = z.object({
  ...baseShape,
  key: z.string().min(1),
  value: z.unknown(),
});
export type Setting = z.infer<typeof settingSchema>;

/** Well-known setting keys with their value schemas. Areas may add their own keys next to these. */
export const SETTING_SCHEMAS = {
  timezone: z.string(),
  language: z.enum(['de', 'en']),
  default_runner: z.string().nullable(),
  default_model: z.string(),
  automation_paused: z.boolean(),
  daily_budget_usd: z.number().nonnegative().nullable(),
  max_parallel: z.number().int().positive(),
} as const;
export type SettingKey = keyof typeof SETTING_SCHEMAS;

export const DEFAULT_SETTINGS: { [K in SettingKey]: z.infer<(typeof SETTING_SCHEMAS)[K]> } = {
  timezone: 'Europe/Berlin',
  language: 'de',
  default_runner: null,
  default_model: 'auto',
  automation_paused: false,
  daily_budget_usd: null,
  max_parallel: 2,
};
