import { useConfirmedComplete } from '../../automation/state/confirmComplete.ts';
import { policyExpired, activeOrder, type TicketAutomation } from '../../automation/api.ts';
import { OrderActions } from '../../automation/OrderStatus.tsx';
import { useConfirm } from '../Confirmation.tsx';
import { Recovery } from '../Recovery.tsx';
import { canReview, Review } from './Review.tsx';
/** Runs of a card in the side panel: newest first, with the actions for the latest one. */
import { useMoveCard } from '../../board/api.ts';
import { nextStep } from './nextStep.ts';
import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { workspaceQuery } from '../../board/workspace.ts';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../i18n/format.ts';
import { isFinalStatus } from '@runlane/shared';
import { RunChanges } from '../diff/RunChanges.tsx';
import { Glyph } from '../Glyph.tsx';
import { openLinks } from './FollowUps.tsx';
import type { ApiCard, BoardData, CardLink } from '../../board/types.ts';
import { api } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { cardRunsQuery, useAutomation, useLiveRuns, useRunAction } from '../../runs/api.ts';
import { formatCost } from '../../runs/format.ts';
import { Button } from '../Button.tsx';
import { costBlocksStart } from '../run/CostPreview.tsx';
import { RunActions } from '../run/RunActions.tsx';
import { RunHints } from '../run/RunHints.tsx';
import { MissingWork } from '../run/RunDetails.tsx';
import { StatusBadge } from '../run/StatusBadge.tsx';
import { formatTime } from './actor.ts';
import { resolvePermissions } from '../../lib/permissions.ts';
import { MergeButton } from './MergeButton.tsx';
import { ProjectLimitLink } from '../project/ProjectLimitLink.tsx';
import { queueText } from '../run/queueText.ts';

/** Pull request of the card (AP 2.5); the server also asks the provider every few minutes. */
function PullRequest({ pr }: { pr: NonNullable<ApiCard['pr']> }) {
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
      {sync.error && <Recovery error={sync.error} />}
    </div>
  );
}

export function CardRuns({
  card,
  board,
  readOnly = false,
  managed = false,
  stated = false,
}: {
  card: ApiCard;
  board: BoardData;
  readOnly?: boolean;
  managed?: boolean;
  /** The card's state says what it waits for; nothing here says it again. */
  stated?: boolean;
}) {
  const { t } = useTranslation('runs');
  const data = useQuery({
    ...cardRunsQuery(card.ref),
    refetchInterval: card.kind === 'code' ? 20000 : false,
  });
  const owner = useQuery(meQuery).data?.role === 'owner';
  const automation = useAutomation(owner);
  useLiveRuns();

  const runs = data.data?.runs.toReversed() ?? [];
  const latest = runs[0];
  const work = useQuery({
    ...workspaceQuery,
    enabled: latest?.status === 'queued',
  }).data?.byId.get(card.id);
  const open = latest && !isFinalStatus(latest.status);
  const changed = runs.find((run) => run.branch && isFinalStatus(run.status));

  return (
    <section aria-label={t('list.title')} className="flex flex-col gap-2">
      {board && !readOnly && !card.archived && (
        <Link
          className="btn"
          to={'/projects/' + board.project.slug + '/planning'}
          search={{ source: card.id }}
        >
          {t('planning:planTitle')}
        </Link>
      )}
      <h3 className="font-semibold">{t('list.title')}</h3>
      {data.error && <Recovery error={data.error} />}
      {!!data.data?.waiting_for.length && (
        <p className="text-sm text-warning">
          {t('list.waitingFor', { refs: data.data.waiting_for.join(', ') })}
        </p>
      )}
      {!stated && latest?.status === 'queued' && work?.queueReason && (
        <p className="text-sm text-warning">{queueText(t, work)}</p>
      )}
      {owner && (
        <ProjectLimitLink
          project={board.project}
          waiting={latest?.status === 'queued' && work?.queueReason === 'project_limit'}
        />
      )}
      {!stated && !open && automation.data?.paused && (
        <p className="text-sm text-warning">{t('paused')}</p>
      )}
      {!stated && !open && automation.data?.budget_exhausted && (
        <p className="text-sm text-warning">{t('budgetExhausted')}</p>
      )}
      {!stated &&
        latest?.status === 'queued' &&
        !data.data?.last_failure &&
        latest.not_before &&
        Date.parse(latest.not_before) > Date.now() && (
          <p className="text-sm text-muted">
            {t('retryAt', { time: formatDateTime(latest.not_before) })}
          </p>
        )}
      {card.pr && <PullRequest pr={card.pr} />}
      {data.data && runs.length === 0 && <p className="text-sm text-muted">{t('list.empty')}</p>}
      <ul className="flex flex-col gap-2">
        {runs.map((run) => (
          <li key={run.id} className="rounded-control border border-border">
            <Link
              to={`/runs/${run.id}`}
              className="flex min-h-11 flex-wrap items-center gap-x-3 px-3 py-2 hover:bg-surface-2"
            >
              <span className="font-medium">{t('list.attempt', { attempt: run.attempt })}</span>
              <StatusBadge status={run.status} reason={run.exit_reason} />
              <span className="text-sm text-muted">{formatTime(run.created_at)}</span>
              {run.usage?.cost_usd !== undefined && (
                <span className="text-sm text-muted">
                  {run.usage.cost_estimated
                    ? t('card:notes.estimated', { cost: formatCost(run.usage.cost_usd) })
                    : formatCost(run.usage.cost_usd)}
                </span>
              )}
              <span className="ml-auto text-sm text-accent">{t('list.open')}</span>
            </Link>
          </li>
        ))}
      </ul>
      {latest && <MissingWork run={latest} />}
      {changed && (
        <div id="card-changes" tabIndex={-1}>
          <RunChanges
            key={'changes:' + changed.id}
            runId={changed.id}
            status={changed.status}
            canComment={!readOnly && !card.archived && changed === latest}
          />
        </div>
      )}
      {!readOnly && latest?.status === 'needs_input' && (
        <p className="text-sm text-warning">{t('list.answerBelow')}</p>
      )}
      {!managed && !readOnly && latest && (
        <RunActions key={latest.id} run={latest} answer={false} />
      )}
      {latest && (
        <RunHints key={`hints-${latest.id}`} run={latest} edit={!readOnly && !card.archived} />
      )}
    </section>
  );
}

export function RunFooter({
  order,
  orderUnavailable,
  externalPending,
  card,
  board,
  close,
  onChanges,
  followUps = [],
  onKind,
}: {
  card: ApiCard;
  board: BoardData;
  order?: TicketAutomation | undefined;
  orderUnavailable?: boolean;
  externalPending?: boolean;
  close?: () => void;
  /** Shows the changes of a run without a pull request. */
  onChanges: () => void;
  followUps?: CardLink[] | undefined;
  /** Turns the card into one whose agent may change the code. */
  onKind?: (() => void) | undefined;
}) {
  const { t } = useTranslation('runs');
  const data = useQuery(cardRunsQuery(card.ref));
  const rights = resolvePermissions(board.permissions);
  const readOnly = !rights.edit;
  const latest = data.data?.runs.at(-1);
  const open = latest && !isFinalStatus(latest.status);
  const automation = useAutomation(rights.admin);
  const ask = useConfirm();
  const start = useRunAction();
  const changingAgent = useIsMutating({ mutationKey: ['agent-config', card.ref] });
  const capacity = data.data?.capacity;
  const queue =
    capacity?.status === 'offline' ||
    capacity?.status === 'busy' ||
    automation.data?.paused ||
    automation.data?.budget_exhausted;
  const changingCard = useIsMutating({ mutationKey: ['card-update', card.ref] });
  const work = useQuery({
    ...workspaceQuery,
    enabled: latest?.status === 'queued',
  }).data?.byId.get(card.id);
  const move = useMoveCard(board.project.slug, useConfirmedComplete());
  const doneColumn = board.columns.find(
    (c) => c.role === 'done' && c.trigger?.on_enter !== 'start_run',
  );
  const step = nextStep({
    role: board.columns.find((c) => c.id === card.column_id)?.role,
    run: latest,
    pr: card.pr,
    openFollowUps: openLinks(followUps).length,
  });
  const nextCard = openLinks(followUps)[0];
  const reviewable = canReview(card) && (rights.admin || rights.review);
  const finishable = step === 'finish' && !!doneColumn;
  // What only a person can do may still be handed to an agent, but not as the main button.
  const startable = step === 'start' || step === 'restart' || (step === 'finish' && !latest);
  const managed = activeOrder(order?.intent);
  const offer = !!(
    order?.can_manage &&
    order.policy.mode !== 'off' &&
    !managed &&
    startable &&
    !order.plan_id &&
    ['code', 'action', 'research'].includes(card.kind) &&
    (!card.schedule || 'at' in card.schedule || order.policy.mode !== 'observe') &&
    !card.archived
  );
  const direct = !order?.plan_id && !managed && (!offer || order?.policy.mode === 'observe');
  const waitsFor = latest?.status === 'queued' && work?.queueReason ? work : undefined;
  return (
    <footer className="tk-footer">
      {(start.error ?? move.error) && <Recovery error={start.error ?? move.error} />}
      {offer && order && data.data && (
        <p className="tk-what">
          {card.schedule && order.policy.mode !== 'observe'
            ? 'at' in card.schedule
              ? t('orders:takeSchedule')
              : t('orders:takeSeries')
            : t('orders:description.' + order.policy.mode)}{' '}
          {order.policy.paused
            ? t('orders:pauseHint')
            : policyExpired(order.policy)
              ? t('orders:expiredHint')
              : order.policy.mode !== 'observe' && t('orders:waitHint')}
        </p>
      )}
      {direct && !offer && !readOnly && startable && !card.archived && data.data && (
        <p className="tk-what">
          {t('next.what.' + card.kind, { defaultValue: '' })}{' '}
          {card.kind === 'action' && board.repos.length > 0 && onKind && (
            <button type="button" onClick={onKind}>
              {t('next.toCode')}
            </button>
          )}
        </p>
      )}
      <div className="tk-actions">
        <span className="tk-cap" role="status">
          {waitsFor ? (
            <>
              <i className="busy" />
              {queueText(t, waitsFor)}
            </>
          ) : (
            capacity && (
              <>
                <i className={latest?.status === 'running' ? 'online' : capacity.status} />
                {t('card:drawer.' + (latest?.status === 'running' ? 'working' : capacity.status))}
              </>
            )
          )}
        </span>
        {close && (
          <button className="btn tk-dismiss" onClick={close}>
            {t('common:close')}
          </button>
        )}
        {reviewable && step !== 'done' && (
          <Review card={card} slug={board.project.slug} primary={step === 'review'} />
        )}
        <MergeButton card={card} />
        {step === 'review' && !reviewable && card.pr && (
          <a className="btn primary" href={card.pr.url} target="_blank" rel="noreferrer">
            {t('next.openPr')}
          </a>
        )}
        {step === 'follow' && nextCard && (
          <Link className="btn primary" to={'/projects/' + board.project.slug + '/' + nextCard.ref}>
            {t('next.follow', { ref: nextCard.ref })}
          </Link>
        )}
        {step === 'changes' && (
          <Button className="brand" onClick={onChanges}>
            {t('card:review.title')}
          </Button>
        )}
        {order?.plan_id && (
          <Link
            className="btn"
            to={'/projects/' + board.project.slug + '/planning'}
            search={{ plan: order.plan_id }}
          >
            {t('orders:planLink')}
          </Link>
        )}
        {open && !managed && !readOnly && (
          <Button
            variant="secondary"
            disabled={start.isPending}
            onClick={async () => {
              if (await ask(t('actions.confirmCancel')))
                start.mutate({ type: 'cancel', id: latest.id });
            }}
          >
            <Glyph name="Pause" size={16} />
            {t('actions.cancel')}
          </Button>
        )}
        {open && readOnly && (
          <Link className="btn primary" to={'/runs/' + latest.id}>
            <Glyph name="Activity" size={16} />
            {t('card:drawer.showRun')}
          </Link>
        )}
        {!readOnly && order && !card.archived && (managed || (offer && data.data)) && (
          <OrderActions
            order={order}
            card={card}
            disabled={!!orderUnavailable || changingCard > 0 || changingAgent > 0}
            starting={offer}
            series={!!card.schedule && !('at' in card.schedule)}
            hasRun={!!open}
            retryAllowed={
              !!order.intent &&
              !!data.data &&
              !data.error &&
              !externalPending &&
              latest?.status !== 'succeeded' &&
              [
                'failed',
                'cancelled',
                'changed',
                'policy_changed',
                'source_changed',
                'expired',
                'configuration',
              ].includes(order.intent.reason) &&
              (!order.intent.run_id ||
                data.data.runs.some(
                  (run) =>
                    run.id === order.intent?.run_id &&
                    ['failed', 'timed_out', 'cancelled'].includes(run.status),
                ))
            }
          />
        )}
        {direct && !readOnly && startable && !card.archived && data.data && (
          <Button
            variant={finishable ? 'secondary' : 'primary'}
            className={finishable ? '' : 'brand'}
            disabled={
              !!orderUnavailable ||
              changingAgent > 0 ||
              changingCard > 0 ||
              !!data.error ||
              start.isPending ||
              !!data.data.cost_error ||
              costBlocksStart(data.data.cost) ||
              data.data.waiting_for.length > 0 ||
              !card.body.trim() ||
              (card.kind === 'code' && !board?.repos.length)
            }
            onClick={() => start.mutate({ type: 'start', cardRef: card.ref })}
          >
            <Glyph name="Play" size={16} />
            {t(
              queue
                ? 'workspace:enqueue'
                : step === 'restart'
                  ? 'next.restart'
                  : finishable
                    ? 'next.agent'
                    : 'list.start',
            )}
          </Button>
        )}
        {!managed && !readOnly && finishable && !card.archived && data.data && (
          <Button
            className="brand"
            disabled={move.isPending}
            onClick={() =>
              move.mutate({
                card,
                target: { column_id: doneColumn.id, before_id: null, after_id: null },
              })
            }
          >
            <Glyph name="Check" size={16} />
            {t('next.finish')}
          </Button>
        )}
      </div>
    </footer>
  );
}
