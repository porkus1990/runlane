import { z } from 'zod';
import { actorSchema, baseShape, idSchema } from '../common.ts';

export const COMMENT_KINDS = ['comment', 'question', 'answer', 'plan', 'summary'] as const;
export const commentKindSchema = z.enum(COMMENT_KINDS);
export type CommentKind = z.infer<typeof commentKindSchema>;

export const cardCommentSchema = z.object({
  ...baseShape,
  card_id: idSchema,
  author: actorSchema,
  body: z.string(),
  kind: commentKindSchema,
  /** Set only on texts Runlane wrote itself (`system-text.ts`); `body` stays the German fallback. */
  code: z.string().nullish(),
  params: z.record(z.string(), z.unknown()).nullish(),
});
export type CardComment = z.infer<typeof cardCommentSchema>;

export const commentCreateSchema = z.object({
  body: z.string().min(1),
  kind: commentKindSchema.default('comment'),
});
export type CommentCreate = z.input<typeof commentCreateSchema>;

const optionKey = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
export const runInputSchema = z.object({
  question_id: idSchema.optional(),
  option_id: optionKey.optional(),
  text: z.string().trim().min(1).max(20_000),
});

export const questionChoicesSchema = z
  .strictObject({
    options: z
      .array(
        z.strictObject({
          id: optionKey,
          label: z.string().trim().min(1).max(100),
          answer: z.string().trim().min(1).max(600),
          consequence: z.string().trim().min(1).max(400).optional(),
        }),
      )
      .min(1)
      .max(6),
    recommended_option_id: optionKey.optional(),
    rationale: z.string().trim().min(1).max(400).optional(),
  })
  .refine(({ options, recommended_option_id, rationale }) => {
    const keys = new Set(options.map((o) => o.id));
    return (
      keys.size === options.length &&
      (!recommended_option_id || keys.has(recommended_option_id)) &&
      (!rationale || !!recommended_option_id)
    );
  });
export type QuestionChoices = z.infer<typeof questionChoicesSchema>;
