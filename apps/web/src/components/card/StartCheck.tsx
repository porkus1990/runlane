import { cardRepository } from '@runlane/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { useQuery } from '@tanstack/react-query';
import { workspaceQuery } from '../../board/workspace.ts';
import { Glyph } from '../Glyph.tsx';
import { Dialog } from '../Dialog.tsx';
import { resolvePermissions } from '../../lib/permissions.ts';
import { Repositories } from '../project/ProjectSettings.tsx';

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
}: {
  card: ApiCard;
  board: BoardData;
  capacity?: { executor: string; status: string };
  queued: boolean;
}) {
  const { t } = useTranslation('workspace');
  const [repos, setRepos] = useState(false);
  const blocked = useQuery({
    ...workspaceQuery,
    select: (cards) => cards.byId.get(card.id)?.blocked,
  }).data;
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
  if (!blocked && steps.every((s) => s.ok) && capacity?.status !== 'busy') return null;
  return (
    <div className="mb-2">
      {blocked && !queued && (
        <div className="mb-3 flex items-center gap-3 rounded-panel bg-[var(--attention)] p-4 text-sm">
          <Glyph name="CircleAlert" />
          <div>
            <strong>{t('unstarted')}</strong>
            <p>{t('manual')}</p>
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
        <Dialog title={t('project:link')} onClose={() => setRepos(false)}>
          <Repositories project={board.project} repos={board.repos} />
        </Dialog>
      )}
    </div>
  );
}
