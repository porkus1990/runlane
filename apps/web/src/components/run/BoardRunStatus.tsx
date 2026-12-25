import type { ReactNode } from 'react';
import { Elapsed } from './Elapsed.tsx';
import { useQuery } from '@tanstack/react-query';
import { projectRunsQuery } from '../../runs/api.ts';
import { Icon } from '../Icon.tsx';
import { StatusBadge } from './StatusBadge.tsx';

/** Show live run details while relevant, then the regular workspace badge. */
export function BoardRunStatus({
  projectId,
  cardId,
  children,
}: {
  projectId: string;
  cardId: string;
  children: ReactNode;
}) {
  const run = useQuery({
    ...projectRunsQuery(projectId),
    select: (latest) => latest[cardId],
  }).data;
  const status = run?.status;
  if (!run || !status || status === 'succeeded' || status === 'cancelled') return children;
  const pending = status === 'needs_input' || status === 'awaiting_approval';
  return (
    <span
      className={pending ? 'flex flex-wrap items-center gap-1.5 text-sm text-warning' : 'text-xs'}
    >
      {pending && <Icon name="clock" />}
      <StatusBadge status={status} reason={run.exit_reason} />
      <span className="block break-all text-xs text-muted">
        {run.executor} {run.model} · <Elapsed run={run} />
      </span>
    </span>
  );
}
