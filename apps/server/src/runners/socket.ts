import type { WebSocket } from '@fastify/websocket';
import { MAX_MESSAGE_BYTES, type Connection } from '@werkbank/runner-core';

/** Wraps an accepted WebSocket; oversized messages close it. */
export function socketConnection(socket: WebSocket): Connection {
  socket.on('error', () => socket.terminate());
  return {
    send: (data) => {
      if (socket.readyState === socket.OPEN) socket.send(data);
    },
    onMessage: (listener) => {
      socket.on('message', (data) => {
        const text = String(data);
        if (text.length > MAX_MESSAGE_BYTES) return socket.close(1009);
        listener(text);
      });
    },
    onClose: (listener) => {
      socket.on('close', () => listener());
    },
    close: () => socket.close(),
  };
}
