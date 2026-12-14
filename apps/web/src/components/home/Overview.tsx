import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openApprovalsQuery, useLiveApprovals } from '../../approvals/api.ts';
import type { ApiCard, ProjectSummary } from '../../board/types.ts';
import { waitingQuery } from '../../board/api.ts';
import { api, errorText } from '../../lib/api.ts';
import { useAutomation, useLiveRuns, type RunSummary, type CardRef } from '../../runs/api.ts';
import { formatCost, formatNumber, totalTokens, isWorking } from '../../runs/format.ts';
import { StatusBadge } from '../run/StatusBadge.tsx';
import { Elapsed } from '../run/Elapsed.tsx';
import { Icon } from '../Icon.tsx';
import { Panel } from '../Panel.tsx';

export type Entry = RunSummary & { card: CardRef };
export const active = {
  queryKey: ['runs', 'active'],
  queryFn: () =>
    api<{ runs: Entry[] }>(
      '/runs?limit=500&status=queued&status=running&status=claimed&status=preparing&status=needs_input&status=awaiting_approval',
    ).then((r) => r.runs),
};
function roleQuery(role: string) {
  return {
    queryKey: ['projects', role],
    queryFn: () => api<{ cards: ApiCard[] }>('/cards?role=' + role).then((r) => r.cards),
  };
}
export function Overview({ projects }: { projects: ProjectSummary[] }) {
  const { t } = useTranslation('home');
  const waiting = useQuery(waitingQuery),
    review = useQuery(roleQuery('review')),
    blocked = useQuery(roleQuery('blocked')),
    approvals = useQuery(openApprovalsQuery),
    runs = useQuery(active),
    budget = useAutomation();
  useLiveRuns();
  useLiveApprovals();
  const [filter, setFilter] = useState('');
  const map = new Map(projects.map((p) => [p.id, p.slug]));
  const work = runs.data?.filter((r) => isWorking(r.status) || r.status === 'queued') ?? [];
  const items = [
    ...(approvals.data ?? []).map((a) => ({
      to: '/approvals/' + a.id,
      card: a.card,
      action: 'approve',
    })),
    ...(runs.data ?? [])
      .filter((r) => r.status === 'needs_input')
      .map((r) => ({ to: '/runs/' + r.id, card: r.card, action: 'answer' })),
    ...(
      [
        ['waiting', waiting.data],
        ['blocked', blocked.data],
        ['review', review.data],
      ] as const
    ).flatMap(([action, cards]) =>
      (cards ?? [])
        .filter((c) => map.has(c.project_id))
        .map((card) => ({
          to: '/projects/' + map.get(card.project_id) + '/' + card.ref,
          card,
          action,
        })),
    ),
  ].filter(
    (x, i, all) => x.action === 'approve' || all.findIndex((y) => y.card.id === x.card.id) === i,
  );
  const visible = items.filter((i) => !filter || (filter === 'review') === (i.action === 'review'));
  const failure = [waiting, review, blocked, approvals, runs, budget].find((q) => q.error)?.error;
  return (
    <>
      {failure && (
        <p role="alert" className="text-danger">
          {errorText(t, failure)}
        </p>
      )}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border sm:grid-cols-4">
        {(
          [
            ['inbox', items.filter((i) => i.action !== 'review').length],
            ['review', items.filter((i) => i.action === 'review').length],
            ['active', work.filter((r) => isWorking(r.status)).length],
            ['today', budget.data ? formatCost(budget.data.spent_today_usd) : '–'],
          ] as const
        ).map(([name, value]) => {
          const content = (
            <>
              <span className="text-sm text-muted">{t('desk.' + name)}</span>
              <strong className="block text-2xl tabular-nums">{value}</strong>
            </>
          );
          const style = 'bg-surface px-5 py-3 text-left hover:bg-surface-2';
          return name === 'review' || name === 'inbox' ? (
            <button
              key={name}
              aria-pressed={filter === name}
              className={style + ' aria-pressed:shadow-[inset_0_-3px_var(--brand)]'}
              onClick={() => setFilter(filter === name ? '' : name)}
            >
              {content}
            </button>
          ) : (
            <Link key={name} className={style} to="/agents">
              {content}
            </Link>
          );
        })}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Panel className="min-w-0">
          <h2 className="mb-2 font-semibold">{t('desk.' + (filter || 'attention'))}</h2>
          <div className="max-h-72 overflow-auto divide-y divide-border">
            {visible.map(({ to, card, action }) => (
              <Link key={to} to={to} className="flex items-center gap-3 py-2 hover:bg-surface-2">
                <span
                  className={
                    'size-2 shrink-0 rounded-full ' +
                    (action === 'review'
                      ? 'bg-muted'
                      : action === 'blocked'
                        ? 'bg-danger'
                        : 'bg-[var(--brand)]')
                  }
                />
                <span className="min-w-0 flex-1">
                  <small className="block font-mono text-muted">{card.ref}</small>
                  <span className="block truncate text-sm font-medium">{card.title}</span>
                </span>
                <span className="text-sm font-semibold text-accent">{t('desk.' + action)}</span>
                <Icon name="right" />
              </Link>
            ))}
            {!visible.length && !failure && (
              <p className="py-3 text-sm text-muted">
                {t(
                  [waiting, review, blocked, approvals, runs].some((q) => q.isPending)
                    ? 'common:loading'
                    : 'desk.clear',
                )}
              </p>
            )}
          </div>
        </Panel>
        <Panel className="min-w-0">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">{t('desk.runs')}</h2>
            <Link to="/agents" className="text-sm text-accent hover:underline">
              {t('desk.history')} →
            </Link>
          </div>
          {budget.data?.paused && <p className="text-sm text-warning">{t('runs:paused')}</p>}
          <div className="max-h-72 overflow-auto divide-y divide-border">
            {work.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </div>
          {!work.length && !runs.error && (
            <p className="py-3 text-sm text-muted">
              {t(runs.isPending ? 'common:loading' : 'desk.idle')}
            </p>
          )}
        </Panel>
      </div>
    </>
  );
}
export function RunRow({ run: r }: { run: Entry }) {
  return (
    <Link
      to={'/runs/' + r.id}
      className="flex min-w-0 flex-col gap-1 py-3 text-sm hover:bg-surface-2"
    >
      <span className="truncate font-medium">{r.card.title}</span>
      <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
        <span>{r.card.ref}</span>
        <StatusBadge status={r.status} />
        <span className="break-all">
          {r.executor} {r.model}
        </span>
        <Elapsed run={r} />
        {r.usage && totalTokens(r.usage) > 0 && (
          <span>{formatNumber(totalTokens(r.usage))} Tokens</span>
        )}
        {r.usage?.cost_usd != null && formatCost(r.usage.cost_usd)}
      </span>
    </Link>
  );
}
