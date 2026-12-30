/**
 * A code card may ask for work on a pull request that already exists. The agent names it; it is
 * linked only if the card names its number and the host confirms where it belongs.
 */
import type { Card, Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { gitService } from '../git/service.ts';

/** Card event: the named pull request could not be linked. */
export const PULL_UNLINKED = 'automation.pull_unlinked';

export const namedNumbers = (card: Card) =>
  new Set(
    [
      ...[card.title, card.body, card.acceptance, JSON.stringify(card.fields)]
        .join('\n')
        .matchAll(/(?:#|\/pull\/)(\d{1,9})(?!\d)/g),
    ].map((match) => Number(match[1])),
  );

/** The one pull request of the last run that may become the card's. */
export function namedPull(ctx: AppContext, card: Card, run: Run) {
  if (card.kind !== 'code' || card.pr || run.status !== 'succeeded') return null;
  const tried = ctx.repos.cardEvents
    .listByCard(card.id)
    .some((e) => e.type === PULL_UNLINKED && e.payload.run_id === run.id);
  if (tried) return null;
  const named = namedNumbers(card);
  const fromUrl = Number(
    /\/(?:pull|pulls|merge_requests)\/(\d+)$/.exec(run.result?.pr_url ?? '')?.[1],
  );
  const steps = [
    ...(run.result?.pull_requests ?? []),
    ...(fromUrl ? [{ number: fromUrl, repo: undefined }] : []),
  ];
  return steps.find((step) => named.has(step.number)) ?? null;
}

export async function linkPull(ctx: AppContext, card: Card, run: Run, p: AutomationPolicy) {
  const step = namedPull(ctx, card, run);
  if (!step) return;
  const linked = await gitService(ctx)
    .linkNamed(card.id, run.id, step.number, step.repo ?? undefined, p.branch)
    .catch(() => false);
  if (!linked)
    ctx.repos.cardEvents.create({
      card_id: card.id,
      actor: 'system',
      type: PULL_UNLINKED,
      payload: { run_id: run.id, number: step.number },
    });
}
