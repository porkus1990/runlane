/** One shared SSE connection; components subscribe to the event types they care about. */
import { isPractice } from './practice.ts';
import { useEffect, useRef } from 'react';
import type { ServerEvent } from '@runlane/shared';
import { reportConnection } from './connection-status.ts';
import { connectLive, probeSession, type LiveConnection } from './live-connection.ts';
import { queryClient, redirectToLogin } from './query.ts';

type Handler = (event: ServerEvent) => void;

const handlers = new Set<Handler>();
let connection: LiveConnection | null = null;

function dispatch(data: unknown): void {
  const event = data as ServerEvent;
  if (!event || typeof event.type !== 'string') throw new Error('invalid event');
  // One failing handler must not stop the others.
  for (const each of [...handlers]) {
    try {
      each(event);
    } catch {
      /* isolated */
    }
  }
}

function subscribe(handler: Handler): () => void {
  if (isPractice) return () => {};
  handlers.add(handler);
  if (!connection) {
    const current = connectLive({
      open: () => new EventSource('/api/events'),
      onData: dispatch,
      onStatus: (status) => reportConnection('events', status),
      // Events sent while the connection was down are lost, so reload everything. Do not let an
      // old request finish after the catch-up request.
      onReconnected: () =>
        void queryClient.cancelQueries().then(() => {
          if (connection === current) return queryClient.invalidateQueries();
        }),
      probe: probeSession,
      onUnauthorized: redirectToLogin,
    });
    connection = current;
  }
  return () => {
    handlers.delete(handler);
    if (handlers.size === 0) {
      connection?.close();
      connection = null;
      reportConnection('events', null);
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
