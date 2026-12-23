/** P4-3: the runner says how far a run got, and recognises usage limits. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import { runFixture } from '@runlane/shared/fixtures/entities';
import { createFakeExecutor } from './executors/fake.ts';
import { ClaudeStreamParser } from './executors/claude-code-stream.ts';
import { RunnerAgent, type Assignment } from './runner.ts';
import { createSandbox, testCard, testProject, testRepo, type Sandbox } from './testing/git.ts';
import { connectionPair } from './transport.ts';
import type { WireToServer } from './protocol.ts';

let box: Sandbox;
let agent: RunnerAgent | null;
beforeEach(() => {
  box = createSandbox();
});
afterEach(async () => {
  await agent?.stop();
  agent = null;
  box.remove();
});

async function finishedOf(assignment: Partial<Assignment>) {
  const [server, runner] = connectionPair();
  const received: WireToServer[] = [];
  let claimed = false;
  server.onMessage((data) => {
    const message = JSON.parse(data) as WireToServer;
    received.push(message);
    if (message.type === 'hello')
      server.send(JSON.stringify({ type: 'welcome', runner_id: '01JF0000000000000000008888' }));
    if (message.type === 'claim' && !claimed) {
      claimed = true;
      server.send(
        JSON.stringify({
          type: 'assign',
          run: { ...runFixture, executor: 'fake' },
          card: testCard,
          project: testProject,
          repo: testRepo(box.remote),
          prompt: 'Tu was.',
          mcp_config: null,
          secrets: {},
          limits: { max_runtime_min: 5, max_cost_usd: null },
          ...assignment,
        }),
      );
    }
  });
  agent = new RunnerAgent({
    connect: async () => runner,
    executors: [createFakeExecutor()],
    dataDir: box.root + '/runner',
    limits: { max_parallel: 1, resources: {} },
  });
  await agent.start();
  await expect
    .poll(() => received.find((m) => m.type === 'finished'), { timeout: 20_000 })
    .toBeTruthy();
  return received.find((m) => m.type === 'finished')!;
}

test('a fetch that fails ends in the phase before anything ran', { timeout: 30_000 }, async () => {
  const finished = await finishedOf({ repo: testRepo(box.root + '/missing') });
  expect(finished).toMatchObject({ exit_reason: 'prepare_failed', phase: 'prepare' });
});

test('an executor this runner does not have is a configuration error', { timeout: 30_000 }, async () => {
  const finished = await finishedOf({ run: { ...runFixture, executor: 'gemini-cli' } });
  expect(finished).toMatchObject({ exit_reason: 'runner_configuration', phase: 'prepare' });
});

test('a failing setup command is past the harmless phase', { timeout: 30_000 }, async () => {
  const project = testProject;
  const finished = await finishedOf({
    project: { ...project, defaults: { ...project.defaults, setup_command: 'exit 3' } },
  });
  expect(finished).toMatchObject({ exit_reason: 'prepare_failed', phase: 'agent' });
});

test('a rejected rate limit keeps its reset time', () => {
  const parser = new ClaudeStreamParser();
  const line = (status: string) =>
    JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status, resetsAt: 1_800_000_000, rateLimitType: 'five_hour' },
    });
  parser.push(line('allowed_warning'));
  expect(parser.limit).toBeNull();
  parser.push(line('rejected'));
  expect(parser.limit).toEqual({ resetsAt: new Date(1_800_000_000_000).toISOString() });
});
