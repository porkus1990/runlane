/** The review that follows a finished result by itself, if the card or the project wants one. */
import type { Card, Run } from '@runlane/shared';
import { REVIEW_UNAVAILABLE } from '../automation/hands-free.ts';
import { getPolicy, isManaged } from '../automation/store.ts';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';
import { atomically } from './transitions.ts';
import { requestReview, REVIEW_REQUESTED } from './review.ts';
import type { RunService } from './service.ts';

export function reviewAutomatically(ctx: AppContext, runs: RunService, card: Card, run: Run) {
  const policy = isManaged(ctx, card.id) ? getPolicy(ctx, card.project_id) : null;
  const byRule = !!policy && (policy.review || policy.goal !== 'pr');
  const { review_after_success } = card.agent_config;
  if (card.kind !== 'code' || card.archived || !(review_after_success || byRule)) return;
  // Asked for already, such as after a run that was started by hand.
  const asked = ctx.repos.cardEvents
    .listByCard(card.id)
    .some((e) => e.type === REVIEW_REQUESTED && e.payload.run_id === run.id);
  if (asked) return;
  let review: string | null = null;
  try {
    const wanted = byRule
      ? {
          ...card,
          agent_config: {
            ...card.agent_config,
            review_after_success: review_after_success ?? ('same' as const),
          },
        }
      : card;
    review = atomically(ctx, () => requestReview(ctx, runs, wanted, run));
  } catch {
    addSystemComment(ctx, card.id, 'review.not_started');
  }
  // A rule asks for a review that cannot be had: nothing is merged without the owner.
  if (byRule && !review)
    ctx.repos.cardEvents.create({
      card_id: card.id,
      actor: 'system',
      type: REVIEW_UNAVAILABLE,
      payload: { run_id: run.id },
    });
}
