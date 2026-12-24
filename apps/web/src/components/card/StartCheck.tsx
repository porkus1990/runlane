import { cardRepository } from '@runlane/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { useQuery } from '@tanstack/react-query';
import { workspaceQuery } from '../../board/workspace.ts';
import { Glyph } from '../Glyph.tsx';
import { resolvePermissions } from '../../lib/permissions.ts';
import { TaskRepository } from '../project/TaskRepository.tsx';

function reveal(id: string, selector: string) {
  const element = document.getElementById(id)?.querySelector<HTMLElement>(selector);
  if (!element) return;
  if (element instanceof HTMLDetailsElement) {
    element.open = true;
    element.querySelector('summary')?.focus();
  } else {
    if (!document.getElementById(id)?.querySelector('textarea')) element.click();
    requestAnimationFrame(() => document.getElementById(id)?.querySelector('textarea')?.focus());
  }
  element.scrollIntoView({ block: 'center' });
}

export function StartCheck({
  card,
  board,
  capacity,
  queued,
  runsToday,
  waitingFor = [],
}: {
  card: ApiCard;
  board: BoardData;
  capacity?: { executor: string; status: string };
  queued: boolean;
  runsToday?: { used: number; limit: number } | undefined;
  waitingFor?: string[];
}) {
  const { t } = useTranslation('workspace');
  const [repos, setRepos] = useState(false);
  const work = useQuery({
    ...workspaceQuery,
    select: (cards) => {
      const entry = cards.byId.get(card.id);
      return { blocked: entry?.blocked, done: entry?.role === 'done' };
    },
  }).data;
  const blocked = work?.blocked;
  // A used-up day is a reason of its own: no missing detail would change it.
  const limit = !queued && !work?.done && runsToday && runsToday.used >= runsToday.limit;
  const code = card.kind === 'code';
  const repo = cardRepository(card, board.repos);
  const steps = [
    {
      key: 'body',
      ok: !!card.body.trim(),
      label: t('card:body'),
      action: <button onClick={() => reveal('ws-description', 'button')}>{t('complete')}</button>,
    },
    ...(code
      ? [
          {
            key: 'repo',
            ok: !!repo,
            label: repo?.name ?? (board.repos.length ? t('selectTicketRepo') : t('repoMissing')),
            action: board.repos.length ? (
              <button
                onClick={() =>
                  document.querySelector<HTMLSelectElement>('.tk-repo select')?.focus()
                }
              >
                {t('select')}
              </button>
            ) : !resolvePermissions(board.permissions).admin ? (
              <span>{t('owner')}</span>
            ) : (
              <button onClick={() => setRepos(true)}>{t('connect')}</button>
            ),
          },
        ]
      : []),
    ...(capacity
      ? [
          {
            key: 'runner',
            ok: capacity.status !== 'offline',
            label:
              t('card:agent.names.' + capacity.executor, { defaultValue: capacity.executor }) +
              ' · ' +
              t('home:desk.' + capacity.status),
            action: (
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={() =>
                    document.querySelector<HTMLSelectElement>('.task-agent select')?.focus()
                  }
                >
                  {t('select')}
                </button>
                <Link to="/agents" hash="runners">
                  {t('setup')}
                </Link>
              </div>
            ),
          },
        ]
      : []),
  ];
  const complete = steps.every((s) => s.ok);
  if (!blocked && !limit && complete && capacity?.status !== 'busy') return null;
  return (
    <div className="mb-2">
      {(blocked || limit) && !queued && (
        <div className="mb-3 flex items-center gap-3 rounded-panel bg-[var(--attention)] p-4 text-sm">
          <Glyph name="CircleAlert" />
          <div>
            <strong>{t('unstarted')}</strong>
            {limit ? (
              <>
                <p>{t('limitReached', runsToday)}</p>
                {resolvePermissions(board.permissions).admin && (
                  <Link className="underline" to="/settings" hash="settings-automation">
                    {t('changeLimit')}
                  </Link>
                )}
              </>
            ) : (
              <p>
                {!complete
                  ? t('manual')
                  : waitingFor.length
                    ? t('runs:list.waitingFor', { refs: waitingFor.join(', ') })
                    : t('startAgain')}
              </p>
            )}
          </div>
        </div>
      )}
      <div className="ws-panel ws-steps">
        <div>
          <h3 className="font-semibold">{t(queued ? 'runs:status.queued' : 'prepare')}</h3>
          <span>
            {steps.filter((s) => s.ok).length} / {steps.length}
          </span>
        </div>
        {steps.map((s) => (
          <div key={s.key}>
            <span className={s.ok ? 'text-success' : 'text-muted'}>
              <Glyph
                name={
                  s.ok
                    ? 'CircleCheck'
                    : s.key === 'repo'
                      ? 'GitBranch'
                      : s.key === 'runner'
                        ? 'Cpu'
                        : 'FileText'
                }
              />
            </span>
            <span className="min-w-0 flex-1">{s.label}</span>
            {!s.ok && s.action}
          </div>
        ))}
      </div>
      {repos && (
        <TaskRepository project={board.project} repos={board.repos} close={() => setRepos(false)} />
      )}
    </div>
  );
}
