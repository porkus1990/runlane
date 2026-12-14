/** Both transports carry the same JSON strings, so the embedded runner runs the same code. */
import WebSocket from 'ws';
import { HEARTBEAT_INTERVAL_MS, MAX_MESSAGE_BYTES, RUNNER_WS_PATH } from './protocol.ts';

export interface Connection {
  send(data: string): void;
  onMessage(listener: (data: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
  /** Address under which the runner reaches the server's HTTP API, if there is one. */
  readonly serverUrl?: string;
}

/** A connected pair for the embedded runner; delivery is asynchronous and ordered. */
export function connectionPair(): [Connection, Connection] {
  let open = true;
  const messages: ((data: string) => void)[] = [];
  const closers: (() => void)[] = [];
  const close = () => {
    if (!open) return;
    open = false;
    queueMicrotask(() => closers.forEach((listener) => listener()));
  };
  const side = (own: number): Connection => ({
    send(data) {
      if (!open) return;
      queueMicrotask(() => messages[1 - own]?.(data));
    },
    onMessage: (listener) => (messages[own] = listener),
    onClose: (listener) => (closers[own] = listener),
    close,
  });
  return [side(0), side(1)];
}

/** The server refused the token; reconnecting cannot help. */
export class AuthError extends Error {}

export function websocketUrl(server: string): string {
  const url = new URL(server);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error('Die Server-Adresse muss mit http:// oder https:// beginnen.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + RUNNER_WS_PATH;
  return url.href;
}

/** Outgoing connection of a remote runner. Pings detect a server that silently disappeared. */
export function connectWebSocket(
  server: string,
  token: string,
  pingMs = HEARTBEAT_INTERVAL_MS,
): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(websocketUrl(server), {
      headers: { Authorization: `Bearer ${token}` },
      maxPayload: MAX_MESSAGE_BYTES,
      handshakeTimeout: 15_000,
    });
    let onMessage: (data: string) => void = () => {};
    let onClose: () => void = () => {};
    let alive = true;
    let timer: NodeJS.Timeout | undefined;

    socket.on('unexpected-response', (request, response) => {
      request.destroy();
      const status = response.statusCode ?? 0;
      reject(
        status === 401 || status === 403
          ? new AuthError('Der Server lehnt das Token ab (Scope „runner“ nötig).')
          : new Error(`Server antwortet mit Status ${status}.`),
      );
    });
    socket.on('error', (error) => reject(error));
    socket.on('pong', () => (alive = true));
    socket.on('message', (data) => onMessage(String(data)));
    socket.on('close', () => {
      clearInterval(timer);
      onClose();
    });
    socket.on('open', () => {
      timer = setInterval(() => {
        if (!alive) return socket.terminate();
        alive = false;
        socket.ping();
      }, pingMs);
      resolve({
        serverUrl: server,
        send: (data) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(data);
        },
        onMessage: (listener) => (onMessage = listener),
        onClose: (listener) => (onClose = listener),
        close: () => socket.close(),
      });
    });
  });
}
