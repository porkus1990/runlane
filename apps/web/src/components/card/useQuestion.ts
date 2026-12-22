import { useQuery } from '@tanstack/react-query';
import type { CardDetail } from '../../board/types.ts';
import { cardRunsQuery } from '../../runs/api.ts';

export function useQuestion(detail: CardDetail) {
  const waiting = useQuery(cardRunsQuery(detail.card.ref)).data?.runs.find(
    (run) => run.status === 'needs_input',
  );

  const open = detail.comments.findLast((c) => c.kind === 'question' || c.kind === 'answer');
  return { waiting, question: open?.kind === 'question' ? open : undefined };
}
