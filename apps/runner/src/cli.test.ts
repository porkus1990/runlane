import { expect, test } from 'vitest';
import { parseCli } from './cli.ts';

test('parses the runner command', () => {
  const options = parseCli(
    ['runner', '--server', 'http://localhost:4317', '--resource', 'gradle=1', '--label', 'pc'],
    { RUNLANE_RUNNER_TOKEN: 'rl_x' },
  );
  expect(options).toMatchObject({
    server: 'http://localhost:4317',
    token: 'rl_x',
    maxParallel: 2,
    resources: { gradle: 1 },
    labels: ['pc'],
  });
});

test('help without the command, clear errors without echoing values', () => {
  expect(parseCli([], {})).toBeNull();
  expect(() => parseCli(['runner'], {})).toThrow('--server');
  expect(() => parseCli(['runner', '--tokn', 'rl_secret'], {})).toThrow(/^Unbekannte/);
});

test('display of runs', () => {
  const env = { RUNLANE_RUNNER_TOKEN: 'rl_x', RUNLANE_DISPLAY: 'tmux' };
  const args = ['runner', '--server', 'http://localhost:4317'];
  expect(parseCli(args, env)?.display).toBe('tmux');
  expect(parseCli([...args, '--display', 'herdr'], env)?.display).toBe('herdr');
  expect(() => parseCli([...args, '--display', 'screen'], env)).toThrow('--display');
});
