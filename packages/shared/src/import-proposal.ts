/** Structured output of the import analysis run (PLAN 10.1). */
import { z } from 'zod';
import { cardKindSchema } from './common.ts';
import { cardPrioritySchema } from './entities/card.ts';
import { columnRoleSchema, columnTriggerSchema } from './entities/column.ts';

export const importProposalSchema = z.object({
  summary: z.string(),
  stack: z.array(z.string()),
  test_command: z.string().nullable(),
  setup_command: z.string().nullable(),
  columns: z.array(
    z.object({
      name: z.string().min(1),
      role: columnRoleSchema,
      trigger: columnTriggerSchema.nullable(),
    }),
  ),
  cards: z.array(
    z.object({
      title: z.string().min(1),
      body: z.string(),
      kind: cardKindSchema,
      priority: cardPrioritySchema,
      labels: z.array(z.string()),
      /** File, issue or commit the card comes from. */
      source: z.string().min(1),
      evidence: z.string(),
    }),
  ),
  rules: z.string(),
  warnings: z.array(z.string()),
});
export type ImportProposal = z.infer<typeof importProposalSchema>;
