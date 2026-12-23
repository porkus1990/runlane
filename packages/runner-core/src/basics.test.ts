import { describe, expect, test } from 'vitest';
import { agentEnv } from './env.ts';
import { Semaphores } from './semaphores.ts';
import { websocketUrl } from './transport.ts';

describe('semaphores', () => {
  test('grants in order and frees everything of a holder', async () => {
    const semaphores = new Semaphores({ build: 1 });
    const order: string[] = [];
    const release = await semaphores.acquire('build', 'a');
    const b = semaphores.acquire('build', 'b').then(() => order.push('b'));
    const c = semaphores.acquire('build', 'c').then(() => order.push('c'));
    await semaphores.acquire('unlimited', 'a');
    expect(order).toEqual([]);
    release();
    release();
    await b;
    expect(order).toEqual(['b']);
    semaphores.releaseHolder('b');
    await c;
    expect(semaphores.inUse('build')).toBe(1);
  });

  test('an aborted waiter leaves the queue', async () => {
    const semaphores = new Semaphores({ build: 1 });
    const release = await semaphores.acquire('build', 'a');
    const abort = new AbortController();
    const waiting = semaphores.acquire('build', 'b', abort.signal);
    abort.abort(new Error('stop'));
    await expect(waiting).rejects.toThrow('stop');
    release();
    expect(semaphores.inUse('build')).toBe(0);
  });
});

test('agents get neither Runlane settings nor push credentials', () => {
  const env = agentEnv(
    { PATH: '/bin', RUNLANE_MASTER_KEY: 'k', GH_TOKEN: 't', GIT_DIR: '/x', HOME: '/h' },
    { ANTHROPIC_API_KEY: 'a', RUNLANE_GIT_TOKEN: 'g', WERKBANK_GIT_TOKEN: 'g' },
  );
  expect(env).toEqual({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'a' });
});

test('agents see neither RUNLANE_* nor the deprecated WERKBANK_* configuration', () => {
  const env = agentEnv({
    PATH: '/bin',
    RUNLANE_MASTER_KEY: 'k',
    RUNLANE_OIDC_CLIENT_SECRET: 's',
    RUNLANE_RUNNER_TOKEN: 't',
    WERKBANK_MASTER_KEY: 'k',
    RUNLANE_ARCHIVE: '/archive',
  });
  expect(env).toEqual({ PATH: '/bin' });
});

test('the server address becomes the WebSocket address', () => {
  expect(websocketUrl('https://example.org/wb/')).toBe('wss://example.org/wb/api/runners/ws');
  expect(websocketUrl('http://localhost:4317')).toBe('ws://localhost:4317/api/runners/ws');
  expect(() => websocketUrl('ftp://x')).toThrow();
});
