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
});
export type CardComment = z.infer<typeof cardCommentSchema>;

export const commentCreateSchema = z.object({
  body: z.string().min(1),
  kind: commentKindSchema.default('comment'),
});
export type CommentCreate = z.input<typeof commentCreateSchema>;
