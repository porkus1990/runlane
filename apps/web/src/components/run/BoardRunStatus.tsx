import { Elapsed } from './Elapsed.tsx';
import { useQuery } from '@tanstack/react-query';
import { projectRunsQuery } from '../../runs/api.ts';
import { Icon } from '../Icon.tsx';
import { StatusBadge } from './StatusBadge.tsx';

/** State of the newest run on a board card; finished and cancelled runs show nothing. */
export function BoardRunStatus({ projectId, cardId }: { projectId: string; cardId: string }) {
  const run = useQuery({
    ...projectRunsQuery(projectId),
    select: (latest) => latest[cardId],
  }).data;
  const status = run?.status;
  if (!run || !status || status === 'succeeded' || status === 'cancelled') return null;
  const pending = status === 'needs_input' || status === 'awaiting_approval';
  return (
    <span
      className={pending ? 'flex flex-wrap items-center gap-1.5 text-sm text-warning' : 'text-xs'}
    >
      {pending && <Icon name="clock" />}
      <StatusBadge status={status} />
      <span className="block break-all text-xs text-muted">
        {run.executor} {run.model} · <Elapsed run={run} />
      </span>
    </span>
  );
}
