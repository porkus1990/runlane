/** One line above the board: what the automation works on, or why nothing runs. */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { BoardData } from '../board/types.ts';
import { policyExpired, policyQuery } from './api.ts';
import { intentLabel } from './reasons.ts';
import { workspaceQuery } from '../board/workspace.ts';
import { stateLabel } from './state/cardState.ts';

export function AutomationLine({ board }: { board: BoardData }) {
  const { t } = useTranslation('orders');
  const { data } = useQuery({ ...policyQuery(board.project.id), refetchInterval: 10_000 });
  const work = useQuery(workspaceQuery).data?.byId;
  if (!data || !['pr', 'auto'].includes(data.policy.mode)) return null;
  const { policy, intents } = data;
  const open = intents.flatMap((intent) => {
    const card = board.cards.find((c) => c.id === intent.card_id);
    return card && ['queued', 'running', 'review', 'waiting', 'decision'].includes(intent.state)
      ? [{ intent, card }]
      : [];
  });
  // The card's state decides where there is one; the order's own fields only for an old server.
  const stateOf = (card: { id: string }) => work?.get(card.id)?.state;
  const working = open.find(({ intent, card }) => {
    const state = stateOf(card);
    return state ? state.id === 'run' : ['queued', 'running', 'review'].includes(intent.state);
  });
  const blocked = open.find(({ intent, card }) => {
    const state = stateOf(card);
    return state ? state.needsYou : intent.state === 'decision';
  });
  const shown = working ?? blocked ?? open[0];
  const halted = policy.paused || policyExpired(policy);
  const text = halted
    ? 'line.paused'
    : working
      ? 'line.working'
      : blocked
        ? 'line.blocked'
        : shown
          ? 'line.waiting'
          : policy.pickup === false
            ? 'line.manual'
            : 'line.idle';
  return (
    <p role="status" className="px-4 py-2 text-sm md:px-6 [overflow-wrap:anywhere]">
      {t(text)}
      {!halted && shown && (
        <>
          {' '}
          <Link
            className="font-medium underline"
            to={'/projects/' + board.project.slug + '/' + shown.card.ref}
          >
            {shown.card.ref} · {shown.card.title}
          </Link>{' '}
          <span className="text-muted">
            {stateOf(shown.card)
              ? stateLabel(t, stateOf(shown.card)!)
              : intentLabel(t, shown.intent.reason)}
          </span>
        </>
      )}
    </p>
  );
}
