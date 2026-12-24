/** Events of one run, live over SSE (`/api/runs/:id/stream`). */
import { useEffect, useState } from 'react';
import type { RunEventRecord } from '@runlane/shared';
import { reportConnection } from '../lib/connection-status.ts';
import { connectLive, type AuthProbe, type LiveConnection } from '../lib/live-connection.ts';
import { redirectToLogin } from '../lib/query.ts';
import { endsStream } from './timeline.ts';

/** The stream is closed to this user once the run itself is refused or gone. */
async function probeRun(runId: string): Promise<AuthProbe> {
  try {
    const response = await fetch(`/api/runs/${runId}`, { cache: 'no-store' });
    if (response.status === 401) return 'unauthorized';
    if (response.status === 403) return 'forbidden';
    if (response.status === 404) return 'gone';
    return 'ok';
  } catch {
    return 'unreachable';
  }
}

export function useRunEvents(runId: string): { events: RunEventRecord[]; live: boolean } {
  const [state, setState] = useState<{ events: RunEventRecord[]; live: boolean }>({
    events: [],
    live: true,
  });
  useEffect(() => {
    const bySeq = new Map<number, RunEventRecord>();
    let frame = 0;
    let done = false;
    let ended = false;
    let opened = false;
    // Stored events arrive one by one; render them once per frame.
    const publish = () => {
      frame = 0;
      setState({
        events: [...bySeq.values()].sort((a, b) => a.seq - b.seq),
        live: !done && !ended,
      });
    };
    const key = `run:${runId}`;
    setState({ events: [], live: true });
    const connection: LiveConnection = connectLive({
      open: () => new EventSource(`/api/runs/${runId}/stream`),
      onData: (data) => {
        const event = data as RunEventRecord;
        if (!event || typeof event.seq !== 'number') throw new Error('invalid event');
        bySeq.set(event.seq, event);
        if (endsStream(event)) {
          done = true;
          connection.close();
        }
        frame ||= requestAnimationFrame(publish);
      },
      onStatus: (status) => {
        // A finished run is no failure; the banner only reports live runs.
        // Nor is a refusal of something that was never open a withdrawal of access.
        if (status === 'open') opened = true;
        reportConnection(key, done || (status === 'denied' && !opened) ? null : status);
        if (status === 'denied' || (status === 'closed' && !done)) {
          // Access or session is gone: do not keep showing what was read before.
          ended = true;
          bySeq.clear();
          cancelAnimationFrame(frame);
          publish();
        }
      },
      probe: () => probeRun(runId),
      onUnauthorized: redirectToLogin,
    });
    return () => {
      ended = true;
      done = true;
      connection.close();
      reportConnection(key, null);
      cancelAnimationFrame(frame);
    };
  }, [runId]);
  return state;
}
