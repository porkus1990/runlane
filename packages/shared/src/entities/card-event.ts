import { z } from 'zod';
import { actorSchema, baseShape, idSchema, jsonRecordSchema } from '../common.ts';

/** History entry of a card, e.g. `type: "moved"`; source of the activity list. */
export const cardEventSchema = z.object({
  ...baseShape,
  card_id: idSchema,
  type: z.string().min(1),
  actor: actorSchema,
  payload: jsonRecordSchema,
});
export type CardEvent = z.infer<typeof cardEventSchema>;
