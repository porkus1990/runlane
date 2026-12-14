import { expect, test } from 'vitest';
import { isOlderVersion } from '@werkbank/runner-core/version';
import { connectionPair } from '@werkbank/runner-core';
import { RUNNER_PROTOCOL_VERSION } from '@werkbank/shared';
import { createTestApp } from '../testing/app.ts';
import { runnerHub } from './hub.ts';

test('compares versions', () => {
  expect(isOlderVersion('0.9.0', '0.10.0')).toBe(true);
  expect(isOlderVersion('1.0.0', '1.0.0')).toBe(false);
  expect(isOlderVersion('1.0.1', '1.0.0')).toBe(false);
  expect(isOlderVersion('dev', '1.0.0')).toBe(false);
});

test('tells an outdated runner after welcoming it', async () => {
  const app = await createTestApp({ WERKBANK_LOG_LEVEL: 'silent' });
  await app.ready();
  const [runner, server] = connectionPair();
  const received: { type: string; code?: string }[] = [];
  runner.onMessage((data) => received.push(JSON.parse(data) as { type: string; code?: string }));
  runnerHub(app.ctx).accept(server, { kind: 'embedded' });
  runner.send(
    JSON.stringify({
      type: 'hello',
      protocol_version: RUNNER_PROTOCOL_VERSION,
      version: '0.0.1',
      capabilities: { executors: [], os: 'linux', tools: [], labels: [] },
      limits: { max_parallel: 1, resources: {} },
      running_runs: [],
    }),
  );
  await expect
    .poll(() => received.map((m) => m.code ?? m.type))
    .toEqual(['welcome', 'runner.outdated']);
  await app.close();
});
