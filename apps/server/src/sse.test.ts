import { Writable } from 'node:stream';
import { expect, test } from 'vitest';
import { sseWrite } from './sse.ts';

test('a client that takes nothing is disconnected instead of buffered without end', () => {
  // Never calls back: like a connection that stopped reading.
  const hanging = new Writable({ highWaterMark: 100, write: () => {} });
  const chunk = 'x'.repeat(100);
  for (let i = 0; i < 20; i += 1) sseWrite(hanging, chunk, 500);
  expect(hanging.destroyed).toBe(true);
  expect(hanging.writableLength).toBeLessThanOrEqual(700);
});

test('a slow moment below the limit keeps the connection', () => {
  const hanging = new Writable({ highWaterMark: 10, write: () => {} });
  sseWrite(hanging, 'x'.repeat(100), 500);
  expect(hanging.destroyed).toBe(false);
});
