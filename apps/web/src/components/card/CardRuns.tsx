import { Recovery } from '../Recovery.tsx';
import { Review } from './Review.tsx';
/** Runs of a card in the side panel: newest first, with the actions for the latest one. */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@werkbank/shared';
import type { ApiCard } from '../../board/types.ts';
import { api } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { cardRunsQuery, useAutomation, useLiveRuns, useRunAction } from '../../runs/api.ts';
import { formatCost } from '../../runs/format.ts';
import { Button } from '../Button.tsx';
import { RunActions } from '../run/RunActions.tsx';
import { StatusBadge } from '../run/StatusBadge.tsx';
import { formatTime } from './actor.ts';
import { MergeButton } from './MergeButton.tsx';

/** Pull request of the card (AP 2.5); the server also asks the provider every few minutes. */
function PullRequest({
  pr,
  card,
  review,
}: {
  pr: NonNullable<ApiCard['pr']>;
  card: ApiCard;
  review?: boolean;
}) {
  const { t } = useTranslation('runs');
  const owner = useQuery(meQuery).data?.role === 'owner';
  // A change arrives as `card.updated`.
  const sync = useMutation({ mutationFn: () => api('/pull-requests/sync', { method: 'POST' }) });
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <a href={pr.url} target="_blank" rel="noreferrer" className="text-accent underline">
        {t('pr.title', {
          number: pr.number,
          state: t(`pr.state.${pr.state}`),
          checks: t(`board:checks.${pr.checks}`),
        })}
      </a>
      {owner && (
        <Button variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate()}>
          {t('pr.refresh')}
        </Button>
      )}
      {(owner || review) &&
        !card.archived &&
        pr.state === 'open' &&
        /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/i.test(pr.url) && (
          <>
            <Review id={card.id} />
            {owner && <MergeButton key={pr.url} cardId={card.id} pr={pr} />}
          </>
        )}
      {sync.error && <Recovery error={sync.error} />}
    </div>
  );
}

export function CardRuns({
  card,
  readOnly = false,
  review,
}: {
  card: ApiCard;
  readOnly?: boolean;
  review?: boolean;
}) {
  const { t } = useTranslation('runs');
  const data = useQuery(cardRunsQuery(card.ref));
  const owner = useQuery(meQuery).data?.role === 'owner';
  const automation = useAutomation(owner);
  const start = useRunAction();
  useLiveRuns();

  const runs = data.data?.runs.toReversed() ?? [];
  const latest = runs[0];
  const open = latest && !isFinalStatus(latest.status);

  return (
    <section aria-label={t('list.title')} className="flex flex-col gap-2">
      <h3 className="font-semibold">{t('list.title')}</h3>
      {data.error && <Recovery error={data.error} />}
      {!!data.data?.waiting_for.length && (
        <p className="text-sm text-warning">
          {t('list.waitingFor', { refs: data.data.waiting_for.join(', ') })}
        </p>
      )}
      {latest?.status === 'queued' && automation.data?.paused && (
        <p className="text-sm text-warning">{t('paused')}</p>
      )}
      {latest?.status === 'queued' && automation.data?.budget_exhausted && (
        <p className="text-sm text-warning">{t('budgetExhausted')}</p>
      )}
      {card.pr && <PullRequest card={card} pr={card.pr} review={review} />}
      {data.data && runs.length === 0 && <p className="text-sm text-muted">{t('list.empty')}</p>}
      <ul className="flex flex-col gap-2">
        {runs.map((run) => (
          <li key={run.id} className="rounded-control border border-border">
            <Link
              to={`/runs/${run.id}`}
              className="flex min-h-11 flex-wrap items-center gap-x-3 px-3 py-2 hover:bg-surface-2"
            >
              <span className="font-medium">{t('list.attempt', { attempt: run.attempt })}</span>
              <StatusBadge status={run.status} />
              <span className="text-sm text-muted">{formatTime(run.created_at)}</span>
              {run.usage?.cost_usd !== undefined && (
                <span className="text-sm text-muted">{formatCost(run.usage.cost_usd)}</span>
              )}
              <span className="ml-auto text-sm text-accent">{t('list.open')}</span>
            </Link>
          </li>
        ))}
      </ul>
      {!readOnly && latest?.status === 'needs_input' && (
        <p className="text-sm text-warning">{t('list.answerBelow')}</p>
      )}
      {!readOnly && latest && <RunActions key={latest.id} run={latest} answer={false} />}
      {!readOnly && !open && !card.archived && data.data && (
        <Button
          variant="secondary"
          className="self-start"
          disabled={start.isPending}
          onClick={() => start.mutate({ type: 'start', cardRef: card.ref })}
        >
          {t('list.start')}
        </Button>
      )}
      {start.error && <Recovery error={start.error} />}
    </section>
  );
}
