/** Shapes shared by REST API, SSE stream and web app. */
import { z } from 'zod';
import { idSchema } from './common.ts';

export const apiErrorSchema = z.object({
  error: z.object({
    /** `<area>.<name>`; the web app translates it as `<area>:errors.<name>`. */
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/** Live update pushed over SSE, e.g. `{ type: "card.moved", project_id, data }`. */
export const serverEventSchema = z.object({
  type: z.string().min(1),
  project_id: idSchema.nullable(),
  data: z.unknown(),
});
export type ServerEvent = z.infer<typeof serverEventSchema>;
