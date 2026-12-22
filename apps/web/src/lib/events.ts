/** One shared SSE connection; components subscribe to the event types they care about. */
import { isPractice } from './practice.ts';
import { useEffect, useRef } from 'react';
import type { ServerEvent } from '@werkbank/shared';
import { queryClient } from './query.ts';

type Handler = (event: ServerEvent) => void;

const handlers = new Set<Handler>();
let source: EventSource | null = null;

function subscribe(handler: Handler): () => void {
  if (isPractice) return () => {};
  handlers.add(handler);
  if (!source) {
    const stream = new EventSource('/api/events');
    source = stream;
    let connected = false;
    source.onopen = () => {
      // Events sent while the connection was down are lost, so reload everything.
      if (connected) {
        // Do not let an old request finish after the catch-up request.
        void queryClient.cancelQueries().then(() => {
          if (source === stream) return queryClient.invalidateQueries();
        });
      }
      connected = true;
    };
    source.onerror = () => {
      // A revoked session closes the event stream before the reconnect attempt.
      if (source !== stream) return;
      void fetch('/api/auth/me', { cache: 'no-store' })
        .then((response) => {
          if (source === stream && response.status === 401) {
            stream.close();
            queryClient.clear();
            location.replace('/login');
          }
        })
        .catch(() => {});
    };
    source.onmessage = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as ServerEvent;
      for (const each of handlers) each(event);
    };
  }
  return () => {
    handlers.delete(handler);
    if (handlers.size === 0) {
      source?.close();
      source = null;
    }
  };
}

/** `prefix` matches the event type or its area, e.g. `card` matches `card.moved`. */
export function useServerEvent(prefix: string, handler: Handler): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(
    () =>
      subscribe((event) => {
        if (event.type === prefix || event.type.startsWith(`${prefix}.`)) latest.current(event);
      }),
    [prefix],
  );
}
