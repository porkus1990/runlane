import { type PlanDraft, planDraftSchema } from '@werkbank/shared';
import { AppError } from '../errors.ts';
import { orderSteps } from './graph.ts';

const invalid = () =>
  new AppError(422, 'planning.invalid_output', 'Die Ausgabe entspricht nicht dem Aufgabenplan.');

export function parsePlanningOutput(output: string, requirements: readonly string[]): PlanDraft {
  let proposed: unknown;
  if (Buffer.byteLength(output) > 24_000) throw invalid();
  try {
    proposed = JSON.parse(output);
  } catch {
    throw invalid();
  }
  const parsed = planDraftSchema.safeParse(proposed);
  if (!parsed.success) throw invalid();
  const draft = parsed.data;
  const specified = new Set(requirements);
  const mapped = new Set(draft.requirements.map((entry) => entry.requirement));
  if (
    !specified.size ||
    mapped.size !== draft.requirements.length ||
    mapped.size !== specified.size ||
    [...specified].some((requirement) => !mapped.has(requirement))
  )
    throw invalid();
  orderSteps(draft);
  return draft;
}
