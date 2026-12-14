import { expect, test } from 'vitest';
import { parseCli } from './cli.ts';

test('parses the runner command', () => {
  const options = parseCli(
    ['runner', '--server', 'http://localhost:4317', '--resource', 'gradle=1', '--label', 'pc'],
    { WERKBANK_RUNNER_TOKEN: 'wb_x' },
  );
  expect(options).toMatchObject({
    server: 'http://localhost:4317',
    token: 'wb_x',
    maxParallel: 2,
    resources: { gradle: 1 },
    labels: ['pc'],
  });
});

test('help without the command, clear errors without echoing values', () => {
  expect(parseCli([], {})).toBeNull();
  expect(() => parseCli(['runner'], {})).toThrow('--server');
  expect(() => parseCli(['runner', '--tokn', 'wb_secret'], {})).toThrow(/^Unbekannte/);
});

test('display of runs', () => {
  const env = { WERKBANK_RUNNER_TOKEN: 'wb_x', WERKBANK_DISPLAY: 'tmux' };
  const args = ['runner', '--server', 'http://localhost:4317'];
  expect(parseCli(args, env)?.display).toBe('tmux');
  expect(parseCli([...args, '--display', 'herdr'], env)?.display).toBe('herdr');
  expect(() => parseCli([...args, '--display', 'screen'], env)).toThrow('--display');
});
