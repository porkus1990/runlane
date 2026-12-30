import { groupCauses } from '../../automation/group.ts';
import { CauseGroup } from '../../automation/CauseGroup.tsx';
import { badgeTone, intentLabel } from '../../automation/reasons.ts';
import landscape from './mountains.svg?url';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { APPROVAL_LIMIT, openApprovalsQuery, useLiveApprovals } from '../../approvals/api.ts';
import type { ProjectSummary } from '../../board/types.ts';
import { attention, lane, type WorkCard } from '../../board/workspace.ts';
import { inboxQuery, needsYou } from './inbox.ts';
import type { CardState } from '@runlane/shared/work-state';
import { STATE_TONE, stateLabel } from '../../automation/state/cardState.ts';
import { StateBadge, StateSentence } from '../../automation/state/StateView.tsx';
import { WaitingList } from './WaitingList.tsx';
import { OverdueList } from './OverdueList.tsx';
import { StaleSync } from '../sync/StaleSync.tsx';
import { queueText } from '../run/queueText.ts';
import { meQuery } from '../../lib/auth.ts';
import { formatDateTime, formatNumber } from '../../i18n/format.ts';
import { Glyph, AgentIcon } from '../Glyph.tsx';
import { LimitNotice } from '../LimitNotice.tsx';
import { api, errorText } from '../../lib/api.ts';
import { useAutomation, useLiveRuns, type RunSummary, type CardRef } from '../../runs/api.ts';
import { formatCost, isWorking } from '../../runs/format.ts';
import { Elapsed } from '../run/Elapsed.tsx';
export type Entry = RunSummary & { card: CardRef; activity?: 'tests' | 'editing' };
export const active = {
  queryKey: ['runs', 'active'],
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const runs: Entry[] = [];
    let offset: number | null = 0;
    do {
      const data: { runs: Entry[]; next?: number | null } = await api(
        '/runs?limit=200&status=queued&status=running&status=claimed&status=preparing&status=needs_input&status=awaiting_approval&view=active&offset=' +
          offset,
        { signal },
      );
      runs.push(...data.runs);
      offset = data.next ?? null;
    } while (offset !== null);
    return runs;
  },
};
const signals = {
  unstarted: ['red', 'CircleAlert', 'solve'],
  failed: ['red', 'CircleAlert', 'solve'],
  unfinished: ['amber', 'ListChecks', 'check'],
  blocked: ['red', 'CircleAlert', 'solve'],
  question: ['amber', 'MessageCircleQuestion', 'answer'],
  waiting: ['amber', 'Clock3', 'openCard'],
  startBlocked: ['red', 'CircleAlert', 'solve'],
  review: ['purple', 'GitPullRequest', 'check'],
  approval: ['amber', 'ShieldCheck', 'check'],
  gmailDelivery: ['amber', 'CircleAlert', 'check'],
} as const;

const stateSignal = (state: CardState) =>
  [
    STATE_TONE[state.id],
    state.id === 'merge'
      ? 'GitPullRequest'
      : state.code === 'question'
        ? 'MessageCircleQuestion'
        : state.id === 'ask'
          ? 'ShieldCheck'
          : 'CircleAlert',
    'openCard',
  ] as const;

export function Badge({ text, color }: { text: string; color: string }) {
  return (
    <span className={'pill ' + color}>
      <i />
      {text}
    </span>
  );
}
export function WorkBadge({ card }: { card: WorkCard }) {
  const { t } = useTranslation('workspace');
  if (card.state) return <StateBadge state={card.state} />;
  if (card.status === 'queued' && card.queueReason)
    return <Badge text={t('queue.' + card.queueReason)} color="amber" />;
  if (card.intentReason && card.status !== 'needs_input' && card.status !== 'awaiting_approval') {
    const tone = badgeTone(card.intentReason);
    return (
      <Badge
        color={tone}
        text={t('orders:badge.' + card.intentReason, {
          defaultValue: card.intentState
            ? t('orders:state.' + card.intentState, { defaultValue: t('orders:badge.other') })
            : t('orders:badge.other'),
        })}
      />
    );
  }
  const found = attention(card);
  const reason = found === 'failed' && card.unfinished ? 'unfinished' : found;
  const col = lane(card);
  if (reason) return <Badge color={signals[reason][0]} text={t(reason)} />;
  if (card.pending) return <Badge color="gray" text={t('dependencies')} />;
  if (col === 'done') return <Badge color="green" text={t(card.accepted ? 'accepted' : 'done')} />;
  if (col === 'running') return <Badge color="blue" text={t('runs:status.' + card.status)} />;
  // A cancelled run is not a draft; the next run or "done" replaces this.
  if (card.status === 'cancelled') return <Badge color="gray" text={t('runs:status.cancelled')} />;
  return <Badge color="gray" text={t(card.scheduled ? 'board:card.scheduled' : 'draft')} />;
}
// A separate, cached file: the artwork has a thousand paths and stays out of the start package.
const landscapeArt = (
  <div className="art" aria-hidden="true">
    <img src={landscape} alt="" />
  </div>
);
export function Overview({
  projects,
  inbox = false,
}: {
  projects: ProjectSummary[];
  inbox?: boolean;
}) {
  const { t } = useTranslation('workspace');
  const user = useQuery(meQuery).data;
  const owner = user?.role === 'owner';
  const workspace = useQuery(inboxQuery);
  const approvals = useQuery(openApprovalsQuery);
  const runs = useQuery(active);
  useLiveRuns();
  useLiveApprovals();
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const cards = workspace.data?.cards ?? [];
  const count = cards.filter((c) => c.status && isWorking(c.status)).length;
  const approvalsByCard = new Map(approvals.data?.map((a) => [a.card.id, a]));
  const [filter, setFilter] = useState(false);
  const [mine, setMine] = useState(false);
  const entries = cards.flatMap((c) => {
    const reason = needsYou(c);
    const project = projectMap.get(c.project_id);
    if (!reason || !project) return [];
    const open = reason === 'gmailDelivery' ? undefined : approvalsByCard.get(c.id);
    const actionable = c.state
      ? !!c.state.primary && open?.can_decide !== false
      : open?.can_decide !== false &&
        (owner ||
          (c.queueReason !== 'external_check' &&
            !(c.intentState === 'decision' && reason === 'unstarted'))) &&
        (owner ||
          (reason !== 'gmailDelivery' &&
            Boolean(
              open || reason === 'approval' || reason === 'review'
                ? project.permissions?.review
                : project.permissions?.edit,
            )));
    const to = '/tasks/' + project.slug + '/' + c.ref;
    return [
      {
        c,
        project,
        reason: open ? ('approval' as const) : reason,
        actionable,
        to: open && actionable ? '/approvals/' + open.id : to,
      },
    ];
  });
  const failure = workspace.error ?? approvals.error ?? runs.error;
  const loading = workspace.isPending || approvals.isPending || runs.isPending;
  const now = new Date();
  const greeting = now.getHours() < 11 ? 'morning' : now.getHours() < 18 ? 'day' : 'evening';
  const visible = entries.filter(
    (e) =>
      (!filter || (e.reason !== 'review' && e.c.state?.id !== 'merge')) && (!mine || e.actionable),
  );
  const grouped = groupCauses(visible, (e) => e.c);
  const rows = (
    <div className="panel">
      {failure && (
        <p role="alert" className="empty">
          {errorText(t, failure)}
        </p>
      )}
      <LimitNotice
        count={approvals.data?.length ?? 0}
        show={(approvals.data?.length ?? 0) >= APPROVAL_LIMIT}
      />
      {!failure && !visible.length && (
        <p className="empty">
          <Glyph name="CheckCheck" />
          {loading ? t('common:loading') : filter ? t('filtered') : t('clear')}
        </p>
      )}
      {grouped.map((group) => (
        <CauseGroup key={group.first.to} first={group.first.c} count={group.items.length}>
          {group.items.map(({ c, reason, project, to, actionable }) => {
            const state = c.state;
            // `state` is the reason of exactly the cards that have one.
            const [tone, symbol, action] = state
              ? stateSignal(state)
              : signals[reason as keyof typeof signals];
            const detail =
              c.missingBody && c.missingRepo
                ? c.missingRunner
                  ? 'allMissing'
                  : 'bothMissing'
                : c.missingRepo
                  ? 'repoMissing'
                  : c.missingBody
                    ? 'bodyMissing'
                    : reason + 'Hint';
            return (
              <Link
                key={to}
                to={to}
                state={{ fromWorkspace: inbox ? '/inbox' : '/' }}
                className="row"
              >
                <div className={'signal ' + tone}>
                  <Glyph name={symbol} size={21} />
                </div>
                <div className="entry">
                  <div className="kicker">
                    <b className={tone}>
                      {state
                        ? stateLabel(t, state)
                        : c.intentState === 'decision' && reason === 'unstarted'
                          ? t('orders:state.decision')
                          : t(reason)}
                    </b>{' '}
                    <span>·</span> {project.name} <span className="ref">{c.ref}</span>
                  </div>
                  <h3>{c.title}</h3>
                  <div className="muted">
                    {state ? (
                      state.code === 'question' && c.hint ? (
                        c.hint
                      ) : (
                        <StateSentence state={state} projectId={c.project_id} clamp />
                      )
                    ) : reason === 'gmailDelivery' ? (
                      t('gmailDeliveryHint')
                    ) : c.queueReason ? (
                      queueText(t, c)
                    ) : c.intentReason && reason === 'unstarted' ? (
                      intentLabel(t, c.intentReason)
                    ) : (
                      c.hint || (c.intentReason ? intentLabel(t, c.intentReason) : t(detail))
                    )}
                  </div>
                </div>
                <span className="go">
                  {state
                    ? actionable && state.primary
                      ? t('state:action.' + state.primary)
                      : t('openCard')
                    : t(actionable ? action : 'openCard')}
                  <Glyph name="ArrowRight" size={15} />
                </span>
              </Link>
            );
          })}
        </CauseGroup>
      ))}
    </div>
  );
  const waiting = (from: '/' | '/inbox') => (
    <WaitingList
      cards={workspace.data?.waiting ?? []}
      count={workspace.data?.waitingCount ?? 0}
      projects={projectMap}
      from={from}
    />
  );
  if (inbox)
    return (
      <>
        <div className="pagetitle">
          <h1>{t('home:desk.inbox')}</h1>
          <p>{t('inboxIntro')}</p>
          {!owner && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
              {t('actionableOnly')}
            </label>
          )}
        </div>
        {rows}
        {waiting('/inbox')}
      </>
    );
  return (
    <>
      <div className="hero">
        {landscapeArt}
        <div className="welcome">
          <div className="eyebrow">
            {formatDateTime(now, { weekday: 'long', day: 'numeric', month: 'long' })}
          </div>
          <h1>{t(greeting, { name: user?.name.trim().split(/\s+/)[0] })}</h1>
          <p>
            {failure
              ? t('unavailable')
              : loading
                ? t('common:loading')
                : t('todo', { count: workspace.data?.count ?? 0 }) + ' ' + t('jobs', { count })}
          </p>
        </div>
      </div>
      {owner && <StaleSync />}
      <div className="grid">
        <section>
          <div className="sectiontitle">
            <h2>
              <button
                title={t('filter')}
                aria-label={t('filter')}
                aria-pressed={filter}
                onClick={() => setFilter(!filter)}
              >
                {t('attention')}
              </button>{' '}
              <b className="count">{grouped.length}</b>
              {filter && <em>{t('hideReviews')}</em>}
            </h2>
            <Link to="/inbox" className="quiet">
              {t('viewAll')} <Glyph name="ArrowRight" size={15} />
            </Link>
          </div>
          {rows}
          {waiting('/')}
          <OverdueList cards={workspace.data?.due ?? []} projects={projectMap} />
        </section>
        <section>
          <div className="sectiontitle">
            <h2>{t('home:desk.active')}</h2>
            {owner && (
              <Link to="/agents" className="quiet" title={t('home:desk.agents')}>
                <span className="live" />
                Live
              </Link>
            )}
          </div>
          <Jobs />
        </section>
      </div>
    </>
  );
}
export function Jobs({ showPause = true }: { showPause?: boolean }) {
  const { t } = useTranslation('workspace');
  const runs = useQuery(active);
  const workspace = useQuery(inboxQuery);
  const budget = useAutomation(useQuery(meQuery).data?.role === 'owner');
  const work = runs.data?.filter((r) => isWorking(r.status) || r.status === 'queued') ?? [];
  const data = budget.data;
  const limit = data?.daily_budget_usd;
  return (
    <div className="panel">
      {showPause && data?.paused && <p className="empty">{t('runs:paused')}</p>}
      {!work.length && (
        <p className="empty">
          {runs.error
            ? errorText(t, runs.error)
            : runs.isPending
              ? t('common:loading')
              : t('home:desk.idle')}
        </p>
      )}
      {work.map((r) => (
        <RunRow key={r.id} run={r} queue={workspace.data?.byId.get(r.card.id)} />
      ))}
      {budget.error && (
        <p role="alert" className="empty">
          {errorText(t, budget.error)}
        </p>
      )}
      {data && (
        <div className="spend">
          <div className="between">
            <span>{t('home:desk.today')}</span>
            <strong>
              {formatCost(data.spent_today_usd).replace(/\s/g, ' ') + ' '}
              {limit != null && <em>{'/ ' + formatNumber(limit) + ' $'}</em>}
            </strong>
          </div>
          {!!data.unknown_cost_runs && (
            <small>{t('automation:unknownCost', { amount: data.unknown_cost_runs })}</small>
          )}
          {limit != null && limit > 0 && (
            <div className="bar">
              <i
                style={{
                  width:
                    Math.min(100, Math.round((data.spent_today_usd * 10000) / limit) / 100) + '%',
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
export function RunRow({ run: r, queue }: { run: Entry; queue?: WorkCard | undefined }) {
  const { t } = useTranslation();
  return (
    <Link className="job" to={'/runs/' + r.id}>
      <div className="between">
        <div className="flex">
          <AgentIcon executor={r.executor} />
          <strong>
            {r.executor === 'codex-cli'
              ? 'Codex'
              : t('card:agent.names.' + r.executor, { defaultValue: r.executor })}
          </strong>
        </div>
        <time>
          <Elapsed run={r} clock />
        </time>
      </div>
      <h4>{r.card.title}</h4>
      <em>
        {isWorking(r.status) && <span className="live" />}
        {queue?.state && queue.state.id !== 'run'
          ? stateLabel(t, queue.state)
          : r.status === 'queued' && queue?.queueReason
            ? queueText(t, queue)
            : r.status === 'preparing'
              ? t('workspace:preparingRun')
              : r.activity
                ? t('workspace:' + r.activity)
                : t('runs:status.' + r.status)}
      </em>
    </Link>
  );
}
