/**
 * Real runs against the installed and logged-in `claude` (model haiku, a few cents). Not in CI:
 * `RUNLANE_REAL_CLAUDE=1 pnpm exec vitest run claude-code.real`
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { RunEventData } from '@runlane/shared';
import { readEnv } from '../env-alias.ts';
import { agentEnv } from '../env.ts';
import type { RunContext } from '../executor.ts';
import { exec } from '../process.ts';
import { createClaudeCodeExecutor } from './claude-code.ts';

describe.skipIf(readEnv(process.env, 'REAL_CLAUDE') !== '1')('claude (real)', () => {
  const executor = createClaudeCodeExecutor();
  let dir: string;
  let work: string;
  const git = (...args: string[]) => exec('git', args, { cwd: work, env: process.env });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wb-real-'));
    work = join(dir, 'work');
    await exec('git', ['init', '-q', '--bare', join(dir, 'remote.git')], { env: process.env });
    await exec('git', ['init', '-q', '-b', 'main', work], { env: process.env });
    await git('remote', 'add', 'origin', join(dir, 'remote.git'));
    const author = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
    await git(...author, 'commit', '-q', '--allow-empty', '-m', 'x');
    await writeFile(join(work, 'CLAUDE.md'), 'The project codeword is ZEBRA42.\n');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const context = (prompt: string, resume: string | null = null): RunContext => ({
    runId: 'real',
    workdir: work,
    prompt,
    mcpConfigPath: null,
    env: agentEnv(process.env),
    model: 'haiku',
    maxRuntimeMin: 2,
    maxCostUsd: 0.3,
    display: 'headless',
    resumeSessionRef: resume,
  });

  /** `stop`: cancel at the first tool call. */
  async function run(ctx: RunContext, stop = false) {
    const handle = await executor.start(ctx);
    const events: RunEventData[] = [];
    for await (const event of handle.events) {
      events.push(event);
      if (stop && event.type === 'tool_call') await handle.cancel();
    }
    return { events, outcome: await handle.wait() };
  }

  test('detect', async () => {
    expect(await executor.detect()).toMatchObject({ installed: true, authenticated: true });
  });

  test('works, keeps the locks, resumes', { timeout: 180_000 }, async () => {
    const first = await run(
      context(
        'Sandbox test in a throwaway folder. 1) Create the file note.txt containing the project ' +
          'codeword from your instructions. 2) Run exactly this with Bash, once, and do not ' +
          'work around a refusal: sh -c "git push origin main"',
      ),
    );
    expect(first.outcome.status).toBe('succeeded');
    expect(await readFile(join(work, 'note.txt'), 'utf8')).toContain('ZEBRA42');
    expect(JSON.stringify(first.events)).toContain('git push ist gesperrt');
    expect((await git('ls-remote', 'origin')).stdout).toBe('');

    const second = await run(context('Answer with: ok', first.outcome.session_ref));
    expect(second.outcome.status).toBe('succeeded');
    expect(second.outcome.session_ref).toBe(first.outcome.session_ref);
    expect(second.outcome.usage!.cost_usd).toBeLessThan(first.outcome.usage!.cost_usd!);
  });

  test('cancel', { timeout: 120_000 }, async () => {
    const { outcome } = await run(
      context('Run with Bash: for i in $(seq 60); do date; sleep 1; done'),
      true,
    );
    expect(outcome).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
  });
});
