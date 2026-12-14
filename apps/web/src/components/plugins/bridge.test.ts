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

  await send({ werkbank: 1, type: 'ready' });
  await send({ werkbank: 1, type: 'request', id: 1, method: 'echo', params: 'hi' });
  await send({ werkbank: 1, type: 'request', id: 2, method: 'toString' });
  await send({ werkbank: 1, type: 'resize', height: 99999 });
  await send({ type: 'ready' });
  await send('ready');

  expect(post.mock.calls.map(([m]) => m)).toEqual([
    { werkbank: 1, type: 'init', context: { card_id: 'c' } },
    { werkbank: 1, type: 'response', id: 1, ok: true, result: 'hi' },
    { werkbank: 1, type: 'response', id: 2, ok: false, error: 'unknown method' },
  ]);
  expect(resize).toHaveBeenCalledWith(4000);
});
