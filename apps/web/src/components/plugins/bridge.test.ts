import { expect, test, vi } from 'vitest';
import { handleFrameMessage, type BridgeOptions } from './bridge.ts';

test('the frame gets its context and only the offered methods', async () => {
  const post = vi.fn();
  const resize = vi.fn();
  const options: BridgeOptions = {
    context: { card_id: 'c' },
    handlers: { echo: (params) => params },
    post,
    resize,
  };
  const send = (data: unknown) => handleFrameMessage(data, options);

  await send({ runlane: 1, type: 'ready' });
  await send({ runlane: 1, type: 'request', id: 1, method: 'echo', params: 'hi' });
  await send({ runlane: 1, type: 'request', id: 2, method: 'toString' });
  await send({ runlane: 1, type: 'resize', height: 99999 });
  await send({ type: 'ready' });
  await send('ready');

  expect(post.mock.calls.map(([m]) => m)).toEqual([
    { runlane: 1, type: 'init', context: { card_id: 'c' } },
    { runlane: 1, type: 'response', id: 1, ok: true, result: 'hi' },
    { runlane: 1, type: 'response', id: 2, ok: false, error: 'unknown method' },
  ]);
  expect(resize).toHaveBeenCalledWith(4000);
});

test('frames that still use the field name of the Werkbank era are understood', async () => {
  const post = vi.fn();
  const options: BridgeOptions = { context: 1, handlers: {}, post, resize: vi.fn() };
  await handleFrameMessage({ werkbank: 1, type: 'ready' }, options);
  expect(post.mock.calls[0]![0]).toEqual({ runlane: 1, type: 'init', context: 1 });
});
