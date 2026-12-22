/** Events of one run, live over SSE (`/api/runs/:id/stream`). */
import { useEffect, useState } from 'react';
import type { RunEventRecord } from '@werkbank/shared';
import { endsStream } from './timeline.ts';

export function useRunEvents(runId: string): { events: RunEventRecord[]; live: boolean } {
  const [state, setState] = useState<{ events: RunEventRecord[]; live: boolean }>({
    events: [],
    live: true,
  });
  useEffect(() => {
    const bySeq = new Map<number, RunEventRecord>();
    let frame = 0;
    let done = false;
    let active = true;
    // Stored events arrive one by one; render them once per frame.
    const publish = () => {
      frame = 0;
      setState({ events: [...bySeq.values()].sort((a, b) => a.seq - b.seq), live: !done });
    };
    const source = new EventSource(`/api/runs/${runId}/stream`);
    setState({ events: [], live: true });
    source.onmessage = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as RunEventRecord;
      bySeq.set(event.seq, event);
      if (endsStream(event)) {
        done = true;
        source.close();
      }
      frame ||= requestAnimationFrame(publish);
    };
    source.onerror = () => {
      void fetch(`/api/runs/${runId}`, { cache: 'no-store' })
        .then((response) => {
          if (!active || ![401, 403, 404].includes(response.status)) return;
          source.close();
          cancelAnimationFrame(frame);
          bySeq.clear();
          done = true;
          publish();
        })
        .catch(() => {});
    };
    return () => {
      active = false;
      source.close();
      cancelAnimationFrame(frame);
    };
  }, [runId]);
  return state;
}
