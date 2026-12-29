/** What else can be done with a finished result: a second agent's look, or all of it again. */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import type { CardEvent } from '@runlane/shared';
import { api } from '../../lib/api.ts';
import { isPractice } from '../../lib/practice.ts';
import { useRunAction, type RunSummary } from '../../runs/api.ts';
import { FollowUps } from './FollowUps.tsx';
import type { ApiCard, BoardData, CardLink } from '../../board/types.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../Confirmation.tsx';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { useResultText } from '../system-text.tsx';
import { Recovery } from '../Recovery.tsx';

/** Finished work starts with what came out; the task it answers follows below. */
export function Result({
  card,
  run,
  events,
  mayReview,
  board,
  followUps,
  readOnly,
}: {
  board: BoardData;
  followUps: readonly CardLink[];
  readOnly: boolean;
  card: ApiCard;
  run: RunSummary;
  events: readonly CardEvent[];
  mayReview: boolean;
}) {
  const { t } = useTranslation('runs');
  const words = useResultText();
  const summary = run.result?.summary;
  const reviewable = mayReview && !events.some((e) => e.type === 'review_of');
  if (!summary && !reviewable && followUps.length === 0) return null;
  return (
    <section
      aria-label={t('next.result')}
      className="mb-5 flex flex-col gap-3 rounded-panel border border-border p-4"
    >
      <h2 className="font-semibold">{t('next.result')}</h2>
      {card.kind === 'action' && board.repos.length > 0 && (
        <p className="text-sm">{t('next.noCode')}</p>
      )}
      {followUps.length > 0 && (
        <FollowUps card={card} board={board} cards={followUps} readOnly={readOnly} />
      )}
      {summary && <MarkdownView text={words(run.result!, summary)} />}
      {reviewable && <AgentReview card={card} events={events} />}
    </section>
  );
}

function AgentReview({ card, events }: { card: ApiCard; events: readonly CardEvent[] }) {
  const { t } = useTranslation('runs');
  const client = useQueryClient();
  const ask = useMutation({
    mutationFn: () => api(`/cards/${card.id}/agent-review`, { method: 'POST' }),
    onSettled: () =>
      Promise.all(
        ['runs', 'board', 'card', 'projects'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
  if (isPractice) return null;
  const asked = events.findLast((e) => e.type === 'review_requested');
  const answered = events.some(
    (e) => e.type === 'review_result' && e.payload.review_card_id === asked?.payload.review_card_id,
  );
  const ref = asked && !answered ? String(asked.payload.ref) : null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted">
        {ref ? t('next.reviewing', { ref }) : t('next.reviewHint')}
      </p>
      {ref ? (
        <Link
          className="self-start text-sm text-accent underline"
          to={`/projects/${card.ref.replace(/-\d+$/, '').toLowerCase()}/${ref}`}
        >
          {t('next.openReview')}
        </Link>
      ) : (
        <Button
          variant="secondary"
          className="self-start"
          disabled={ask.isPending}
          onClick={() => ask.mutate()}
        >
          {t('next.agentReview')}
        </Button>
      )}
      {ask.error && <Recovery error={ask.error} />}
    </div>
  );
}

export function StartOver({ card }: { card: ApiCard }) {
  const { t } = useTranslation('runs');
  const confirm = useConfirm();
  const start = useRunAction();
  return (
    <>
      <Button
        variant="secondary"
        disabled={start.isPending}
        onClick={async () => {
          if (await confirm(t('next.startOverConfirm')))
            start.mutate({ type: 'start', cardRef: card.ref });
        }}
      >
        {t('next.startOver')}
      </Button>
      {start.error && <Recovery error={start.error} />}
    </>
  );
}
