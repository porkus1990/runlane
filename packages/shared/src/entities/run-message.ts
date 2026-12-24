import { z } from 'zod';
import { actorSchema, baseShape, idSchema } from '../common.ts';

/** `after`: with the next follow-up; `now`: stop the run and continue with it at once. */
export const RUN_MESSAGE_MODES = ['after', 'now'] as const;
export const RUN_MESSAGE_STATES = ['pending', 'used', 'withdrawn'] as const;

/** Longest hint; the same limit as for an answer or a rework. */
export const RUN_MESSAGE_MAX_CHARS = 20_000;

export const runMessageInputSchema = z.strictObject({
  text: z.string().trim().min(1).max(RUN_MESSAGE_MAX_CHARS),
  mode: z.enum(RUN_MESSAGE_MODES),
});

/** A hint a person gave the agent of a run. */
export const runMessageSchema = z.object({
  ...baseShape,
  run_id: idSchema,
  author: actorSchema,
  body: z.string(),
  mode: z.enum(RUN_MESSAGE_MODES),
  state: z.enum(RUN_MESSAGE_STATES),
  /** Why a pending hint has not started anything: an error code or a `hint_*` reason. */
  reason: z.string().nullable(),
  /** The run whose assignment contains the hint. */
  used_run_id: idSchema.nullable(),
});
export type RunMessage = z.infer<typeof runMessageSchema>;
export type RunMessageInput = z.infer<typeof runMessageInputSchema>;
