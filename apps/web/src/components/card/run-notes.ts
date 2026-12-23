/** What the runs left on a card, read from its events (the newest entry counts). */
import type { CardEvent, ReviewFinding } from '@runlane/shared';

export interface CriterionAnswer {
  index: number;
  text: string;
  status: 'met' | 'not_met' | 'unclear';
  evidence?: string | null;
}

export function runNotes(events: readonly CardEvent[]) {
  const last = (...types: string[]) => events.findLast((e) => types.includes(e.type));
  const checks = last('checks_failed', 'run_queued', 'accepted');
  const lost = events.findLast(
    (e) =>
      e.type === 'connection_lost' &&
      !events
        .slice(events.indexOf(e) + 1)
        .some(
          (later) =>
            ['connection_restored', 'run_lost', 'run_recovered'].includes(later.type) &&
            later.payload.run_id === e.payload.run_id,
        ),
  );
  return {
    red:
      checks?.type === 'checks_failed'
        ? checks.payload.source === 'ci'
          ? ('ci' as const)
          : ('tests' as const)
        : null,
    lost: lost ? String(lost.payload.run_id) : null,
    /** `undefined`: never reviewed, `null`: reviewed without structured findings. */
    findings: last('review_result')?.payload.findings as ReviewFinding[] | null | undefined,
    criteria: (last('criteria_result')?.payload.criteria ?? []) as CriterionAnswer[],
    suggestion: (last('criteria_suggested')?.payload.criteria ?? []) as string[],
    pending: last('criteria_requested', 'criteria_suggested')?.type === 'criteria_requested',
  };
}
