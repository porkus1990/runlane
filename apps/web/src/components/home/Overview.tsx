import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openApprovalsQuery, useLiveApprovals } from '../../approvals/api.ts';
import type { ProjectSummary } from '../../board/types.ts';
import { attention, workspaceQuery, type WorkCard } from '../../board/workspace.ts';
import { meQuery } from '../../lib/auth.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { Glyph } from '../Glyph.tsx';
import { api, errorText } from '../../lib/api.ts';
import { useAutomation, useLiveRuns, type RunSummary, type CardRef } from '../../runs/api.ts';
import { formatCost, isWorking } from '../../runs/format.ts';
import { StatusBadge } from '../run/StatusBadge.tsx';
import { Elapsed } from '../run/Elapsed.tsx';
export type Entry = RunSummary & { card: CardRef };
export const active = {
  queryKey: ['runs', 'active'],
  queryFn: () =>
    api<{ runs: Entry[] }>(
      '/runs?limit=500&status=queued&status=running&status=claimed&status=preparing&status=needs_input&status=awaiting_approval',
    ).then((r) => r.runs),
};
const signals = {
  unstarted: ['red', 'CircleAlert', 'solve'],
  failed: ['red', 'CircleAlert', 'solve'],
  blocked: ['red', 'CircleAlert', 'solve'],
  question: ['gold', 'MessageCircleQuestion', 'answer'],
  waiting: ['gold', 'Clock3', 'openCard'],
  review: ['iris', 'GitPullRequest', 'check'],
  approval: ['gold', 'ShieldCheck', 'check'],
} as const;

export function WorkBadge({ card }: { card: WorkCard }) {
  const { t } = useTranslation('workspace');
  const reason = attention(card);
  if (reason) return <span className={'ws-badge ' + signals[reason][0]}>{t(reason)}</span>;
  if (card.pending) return <span className="ws-badge">{t('dependencies')}</span>;
  if (card.role === 'done') return <span className="ws-badge mint">{t('done')}</span>;
  if (card.status) return <StatusBadge status={card.status} />;
  if (card.scheduled) return <span className="ws-badge">{t('board:card.scheduled')}</span>;
  return (
    <span className="ws-badge">
      {t(card.role === 'running' ? 'open' : 'board:role.' + card.role)}
    </span>
  );
}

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
  const workspace = useQuery(workspaceQuery);
  const approvals = useQuery(openApprovalsQuery);
  const runs = useQuery(active);
  const budget = useAutomation(owner);
  useLiveRuns();
  useLiveApprovals();
  const [filter, setFilter] = useState(false);
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const cards = workspace.data?.cards ?? [];
  const work = runs.data?.filter((r) => isWorking(r.status) || r.status === 'queued') ?? [];
  const count = cards.filter((c) => c.status && isWorking(c.status)).length;
  const approvalsByCard = new Map(approvals.data?.map((a) => [a.card.id, a]));
  const entries = cards.flatMap((c) => {
    const reason = attention(c);
    const project = projectMap.get(c.project_id);
    if (!reason || !project) return [];
    const open = approvalsByCard.get(c.id);
    const to = '/projects/' + project.slug + '/' + c.ref;
    if (open) return [{ c, project, reason: 'approval' as const, to: '/approvals/' + open.id }];
    return [{ c, project, reason, to }];
  });
  const visible = entries.filter((item) => !filter || item.reason !== 'review');
  const failure = workspace.error ?? approvals.error ?? runs.error;
  const loading = workspace.isPending || approvals.isPending || runs.isPending;
  const now = new Date();
  const greeting = now.getHours() < 11 ? 'morning' : now.getHours() < 18 ? 'day' : 'evening';
  const data = budget.data;
  return (
    <>
      {!inbox && (
        <section className="ws-hero">
          <div>
            <div>{formatDateTime(now, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
            <h1>{t(greeting, { name: user?.name.trim().split(/\s+/)[0] })}</h1>
            <p>
              {failure
                ? t('unavailable')
                : loading
                  ? t('common:loading')
                  : t('todo', { count: entries.length }) + ' ' + t('jobs', { count })}
            </p>
          </div>
        </section>
      )}
      <div className={inbox ? '' : 'ws-grid'}>
        <section className="min-w-0">
          <div className="ws-heading">
            {inbox ? (
              <h1>{t('home:desk.inbox')}</h1>
            ) : (
              <h2>
                {t('attention')} <b className="ws-count">{visible.length}</b>
              </h2>
            )}
            {inbox ? (
              <Link to="/approvals">{t('approvals:nav')}</Link>
            ) : (
              <div className="flex items-center gap-3">
                <button
                  aria-label={t('filter')}
                  title={t('filter')}
                  className="min-h-10"
                  aria-pressed={filter}
                  onClick={() => setFilter(!filter)}
                >
                  <Glyph name="SlidersHorizontal" size={16} />
                  {filter && t('hideReviews')}
                </button>
                <Link className="flex items-center" to="/inbox">
                  {t('home:desk.inbox')} <Glyph name="ArrowRight" size={15} />
                </Link>
              </div>
            )}
          </div>
          <div className={'ws-panel ' + (inbox ? '' : 'ws-scroll')}>
            {failure && (
              <p role="alert" className="p-5 text-danger">
                {errorText(t, failure)}
              </p>
            )}
            {!failure && !visible.length && (
              <p className="p-5 text-sm text-muted">
                {loading ? t('common:loading') : filter ? t('filtered') : t('home:desk.clear')}
              </p>
            )}
            {visible.map(({ c, reason, project, to }) => {
              const [tone, symbol, action] = signals[reason];
              const detail =
                c.missingBody && c.missingRepo
                  ? 'bothMissing'
                  : c.missingRepo
                    ? 'repoMissing'
                    : c.missingBody
                      ? 'bodyMissing'
                      : reason + 'Hint';
              return (
                <Link key={to} to={to} state={{ fromWorkspace: true }} className="ws-row">
                  <span className={'ws-icon ' + tone}>
                    <Glyph name={symbol} size={21} />
                  </span>
                  <div className="min-w-0">
                    <div className="ws-kicker">
                      <strong className={tone}>{t(reason)}</strong> · {project.name}{' '}
                      <span>{c.ref}</span>
                    </div>
                    <h3>{c.title}</h3>
                    <p>{t(detail)}</p>
                  </div>
                  <span className="ws-go">
                    <span>{t(action)}</span>
                    <Glyph name="ArrowRight" size={15} />
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
        {!inbox && (
          <section className="min-w-0">
            <div className="ws-heading">
              <h2>{t('home:desk.runs')}</h2>
              {owner && <Link to="/agents">{t('home:desk.history')}</Link>}
            </div>
            <div className="ws-panel">
              {data?.paused && <p className="p-4 text-sm text-warning">{t('runs:paused')}</p>}
              {!work.length && !runs.error && (
                <p className="p-5 text-sm text-muted">
                  {runs.isPending ? t('common:loading') : t('home:desk.idle')}
                </p>
              )}
              <div className="ws-scroll">
                {work.map((r) => (
                  <RunRow key={r.id} run={r} />
                ))}
              </div>
              {budget.error && (
                <p role="alert" className="p-4 text-danger">
                  {errorText(t, budget.error)}
                </p>
              )}
              {data && (
                <div className="ws-spend">
                  <div>
                    {t('home:desk.today')}{' '}
                    <strong>
                      {formatCost(data.spent_today_usd)}{' '}
                      {data.daily_budget_usd !== null && ' / ' + formatCost(data.daily_budget_usd)}
                    </strong>
                  </div>
                  {data.daily_budget_usd !== null && data.daily_budget_usd > 0 && (
                    <progress
                      aria-label={t('home:desk.today')}
                      max={data.daily_budget_usd}
                      value={data.spent_today_usd}
                    />
                  )}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
export function RunRow({ run: r }: { run: Entry }) {
  const { t } = useTranslation();
  return (
    <Link className="ws-job" to={'/runs/' + r.id}>
      <div className="flex items-center gap-2">
        <Glyph name="SquareTerminal" size={21} />
        <strong>{t('card:agent.names.' + r.executor, { defaultValue: r.executor })}</strong>
        <span className="ml-auto text-xs text-muted">
          <Elapsed run={r} />
        </span>
      </div>
      <h3>{r.card.title}</h3>
      <div className="flex flex-wrap gap-2 text-xs text-muted">
        <StatusBadge status={r.status} />
        {r.card.ref} {r.model} {r.usage?.cost_usd != null && formatCost(r.usage.cost_usd)}
      </div>
    </Link>
  );
}
