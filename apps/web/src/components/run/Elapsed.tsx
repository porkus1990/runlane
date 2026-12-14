import { useEffect, useState } from 'react';
import type { RunSummary } from '../../runs/api.ts';
import { formatDuration } from '../../runs/format.ts';
import { isFinalStatus } from '@werkbank/shared';
export function Elapsed({ run }: { run: RunSummary }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (isFinalStatus(run.status)) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [run.status]);
  if (!run.started_at) return null;
  const ms = (run.finished_at ? Date.parse(run.finished_at) : now) - Date.parse(run.started_at);
  return <span className="tabular-nums">{formatDuration(Math.max(0, ms))}</span>;
}
