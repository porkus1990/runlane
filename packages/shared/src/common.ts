import { z } from 'zod';

/** ULID as text, the primary key of every table. */
export const idSchema = z.ulid();
/** UTC ISO timestamp ("2026-12-12T08:00:00.000Z"). */
export const timestampSchema = z.iso.datetime();
export const jsonRecordSchema = z.record(z.string(), z.unknown());
export type JsonRecord = z.infer<typeof jsonRecordSchema>;

/** Columns shared by all entities. */
export const baseShape = {
  id: idSchema,
  created_at: timestampSchema,
  updated_at: timestampSchema,
};

/** `user:<id>`, `agent:<run id or profile>`, `token:<id>`, `sync:<link id>` (generic sync, SY-3a) or `system`. */
export const actorSchema = z.string().regex(/^(system|(user|agent|token|sync):.+)$/);
export type Actor = z.infer<typeof actorSchema>;

export const APPROVAL_LEVELS = ['none', 'external', 'plan', 'every_step'] as const;
export const approvalLevelSchema = z.enum(APPROVAL_LEVELS);
export type ApprovalLevel = z.infer<typeof approvalLevelSchema>;

export const CARD_KINDS = [
  'code',
  'new_project',
  'action',
  'research',
  'plugin_build',
  'custom',
] as const;
export const cardKindSchema = z.enum(CARD_KINDS);
export type CardKind = z.infer<typeof cardKindSchema>;
