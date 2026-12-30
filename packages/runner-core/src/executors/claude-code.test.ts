import { readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runEventDataSchema, runUsageSchema, type RunEventData } from '@runlane/shared';
import type { RunContext } from '../executor.ts';
import { exec } from '../process.ts';
import { blockedCommand } from './claude-code-guard.ts';
import { ClaudeStreamParser, failureReason } from './claude-code-stream.ts';
import { claudeArgs, claudeEnv, createClaudeCodeExecutor, projectRules } from './claude-code.ts';

const fixtures: Record<string, unknown[]> = JSON.parse(
  readFileSync(new URL('./fixtures/claude-stream.json', import.meta.url), 'utf8'),
);
const fixtureText = (name: string) =>
  fixtures[name]!.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join(
    '\n',
  ) + '\n';

async function parse(name: string) {
  const parser = new ClaudeStreamParser();
  const text = fixtureText(name);
  const events = text.split('\n').flatMap((line) => parser.push(line));
  for (const event of events) runEventDataSchema.parse(event);
  if (parser.result) runUsageSchema.parse(parser.result.usage);
  return { parser, events, result: parser.result };
}

const ofType = (events: RunEventData[], type: RunEventData['type']) =>
  events.filter((event) => event.type === type);

describe('stream-json parser', () => {
  test('each representative stream yields valid events', async () => {
    const names = [
      '01-einfach',
      '02-werkzeug',
      '03-mcp',
      '04-resume',
      '05-fehler-modell',
      '06-fehler-resume',
      '07-budget',
      '08-abgelehnt',
      '09-max-turns',
      '10-fehler-auth',
      '11-abbruch-sigint',
      '12-abbruch-sigterm',
      '13-partial',
      '14-resume-anderer-ordner',
      '16-mode-default',
      '17-resume-budget',
    ];
    for (const name of names) await parse(name);
  });

  test('success, session id and cumulative costs', async () => {
    const first = await parse('01-einfach');
    const resumed = await parse('04-resume');
    expect(first.result).toMatchObject({ isError: false });
    expect(resumed.parser.sessionId).toBe(first.parser.sessionId);
    expect(resumed.result!.totalCostUsd!).toBeGreaterThan(first.result!.totalCostUsd!);
  });

  test('tool calls and results, ToolSearch hidden', async () => {
    const { events } = await parse('03-mcp');
    expect(ofType(events, 'tool_call').map((e) => (e.payload as { tool: string }).tool)).toEqual([
      'mcp__mini__echo',
      'mcp__mini__fail',
    ]);
    expect(ofType(events, 'tool_result').map((e) => e.payload)).toMatchObject([
      { output: 'echo: ping', is_error: false },
      { output: 'intentional failure', is_error: true },
    ]);
  });

  test.each([
    ['05-fehler-modell', 'api_error'],
    ['06-fehler-resume', 'resume_failed'],
    ['07-budget', 'budget_exceeded'],
    ['09-max-turns', 'max_turns'],
    ['10-fehler-auth', 'auth_failed'],
  ])('%s fails as %s', async (name, reason) => {
    const { result } = await parse(name);
    expect(result!.isError).toBe(true);
    expect(failureReason(result!)).toBe(reason);
  });

  test('denied tools are logged; SIGTERM leaves no result', async () => {
    const denied = await parse('08-abgelehnt');
    expect(denied.events).toContainEqual({
      type: 'log',
      payload: {
        level: 'warn',
        message: 'Werkzeug Write wurde abgelehnt.',
        code: 'log.tool_denied',
        params: { tool: 'Write' },
      },
    });
    expect((await parse('12-abbruch-sigterm')).result).toBeNull();
    expect((await parse('06-fehler-resume')).parser.sessionId).toBeNull();
  });
});

describe('locks', () => {
  test.each([
    'git push',
    'git push origin main',
    'git -C . push',
    'git -c a.b=c push origin HEAD:x',
    'cd a && /usr/bin/git push',
    'sh -c "git push origin HEAD:x"',
    'bash -c "echo x | cat; git push"',
    'git --git-dir="a b/.git" push',
    'git \\\n push',
    'gh pr merge 1',
    'x=$(gh api /user)',
  ])('blocks %j', (command) => expect(blockedCommand(command)).toMatch(/gesperrt/));

  test.each([
    'git status',
    'git stash push -m wip',
    'git commit -m "fix push"',
    'git log --grep=push',
    'echo high five',
  ])('allows %j', (command) => expect(blockedCommand(command)).toBeNull());

  test('the hook answers with exit code 2', async () => {
    const guard = fileURLToPath(new URL('./claude-code-guard.ts', import.meta.url));
    const hook = (command: string) =>
      exec(`echo '${JSON.stringify({ tool_input: { command } })}' | "$NODE" "$GUARD"`, [], {
        shell: true,
        env: { NODE: process.execPath, GUARD: guard },
      });
    expect(await hook('git push')).toMatchObject({ code: 2 });
    expect(await hook('git status')).toMatchObject({ code: 0, stderr: '' });
  });

  test('arguments of a run without repository: no file or shell tools', () => {
    const args = claudeArgs({
      model: null,
      maxCostUsd: null,
      resume: null,
      mcpConfigPath: null,
      mcpServers: ['werkbank'],
      projectRules: null,
      prompt: 'x',
      builtinTools: [],
    });
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    const allowed = args.slice(
      args.indexOf('--allowedTools') + 1,
      args.indexOf('--disallowedTools'),
    );
    expect(allowed).toEqual(['mcp__werkbank']);
  });

  test('arguments: prompt after --, restricted tools and settings', () => {
    const args = claudeArgs({
      model: 'auto',
      maxCostUsd: 2,
      resume: 'abc',
      mcpConfigPath: '/x/mcp.json',
      mcpServers: ['werkbank'],
      projectRules: null,
      prompt: '--dangerously-skip-permissions',
    });
    expect(args.slice(-2)).toEqual(['--', '--dangerously-skip-permissions']);
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('mcp__werkbank');
    expect(args).not.toContain('--model');
    const tools = args[args.indexOf('--tools') + 1]!;
    expect(tools).not.toMatch(/PushNotification|SendMessage|Cron|Task/);
    const allowed = args.slice(args.indexOf('--allowedTools'), args.indexOf('--disallowedTools'));
    for (const fileTool of ['Read', 'Edit', 'Write']) expect(allowed).not.toContain(fileTool);
  });

  test('a run without shell has no tool that runs commands', () => {
    const base = { model: null, maxCostUsd: null, resume: null, mcpConfigPath: null };
    const args = claudeArgs({
      ...base,
      mcpServers: [],
      projectRules: null,
      prompt: 'x',
      restrict: 'no_shell',
    });
    expect(args[args.indexOf('--tools') + 1]!.split(',')).not.toContain('Bash');
    const denied = args.slice(args.indexOf('--disallowedTools'));
    expect(denied).toEqual(expect.arrayContaining(['Bash', 'Read(//proc/**)']));
  });

  test('environment: no surrounding session, no stored subscription token, no push', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wb-push-'));
    // Only the temporary folder of the agent is open for the tests of a project.
    const scratch = join(root, 'tmp');
    const repo = join(root, 'repos');
    await mkdir(scratch);
    await mkdir(repo);
    const env = claudeEnv(
      {
        PATH: process.env.PATH!,
        TMPDIR: scratch,
        CLAUDECODE: '1',
        CLAUDE_CODE_SESSION_ID: 'x',
        HERDR_PANE: 'x',
        CLAUDE_CONFIG_DIR: '/c',
        CLAUDE_CODE_OAUTH_TOKEN: 'from-server',
        ANTHROPIC_API_KEY: 'key',
      },
      {},
    );
    expect(Object.keys(env).filter((key) => /^(CLAUDE|HERDR)/.test(key))).toEqual([
      'CLAUDE_CONFIG_DIR',
      'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
    ]);
    expect(env.ANTHROPIC_API_KEY).toBe('key');

    const git = (...args: string[]) => exec('git', args, { cwd: repo, env });
    await git('init', '-q', '--bare', 'remote.git');
    await git('init', '-q', '--bare', join(scratch, 'own.git'));
    await git('init', '-q', '-b', 'main', 'work');
    const work = ['-C', 'work', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
    await git(...work, 'commit', '-q', '--allow-empty', '-m', 'x');
    await git(...work, 'remote', 'add', 'origin', join(repo, 'remote.git'));
    expect((await git(...work, 'fetch', 'origin')).code).toBe(0);
    expect((await git(...work, 'push', 'origin', 'main')).code).not.toBe(0);
    expect((await git(...work, 'push', '../remote.git', 'main')).code).not.toBe(0);
    expect((await git(...work, 'push', join(scratch, 'own.git'), 'main')).code).toBe(0);
    await rm(root, { recursive: true, force: true });
  });
});

describe('read-only runs', () => {
  test('only reading tools, nothing allowed beyond the work directory', () => {
    const args = claudeArgs({
      model: 'haiku',
      maxCostUsd: 1,
      resume: null,
      mcpConfigPath: null,
      mcpServers: [],
      projectRules: null,
      readOnly: true,
      prompt: 'x',
    });
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(args).not.toContain('--allowedTools');
  });
});

describe('executor with a stand-in CLI', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wb-claude-'));
    await mkdir(join(dir, 'work'));
    // Replays the fixture in FIXTURE; with HANG it waits for SIGINT and then replays.
    const script = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.346 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') { console.log('{"loggedIn":true,"authMethod":"claude.ai"}'); process.exit(0); }
const play = () => {
  if (process.env.FIXTURE) process.stdout.write(process.env.FIXTURE);
};
if (process.env.HANG) {
  process.on('SIGINT', () => { play(); process.exit(0); });
  console.log('{"type":"system","subtype":"init","session_id":"s1"}');
  setInterval(() => {}, 1000);
} else play();
`;
    await writeFile(join(dir, 'claude'), script);
    await chmod(join(dir, 'claude'), 0o755);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const executor = () => createClaudeCodeExecutor({ command: join(dir, 'claude') });
  const context = (env: Record<string, string>, resume: string | null = null): RunContext => ({
    runId: 'r',
    workdir: join(dir, 'work'),
    prompt: 'hi',
    mcpConfigPath: null,
    env: { PATH: process.env.PATH!, CLAUDE_CONFIG_DIR: join(dir, 'config'), ...env },
    model: null,
    maxRuntimeMin: 1,
    maxCostUsd: null,
    display: 'headless',
    resumeSessionRef: resume,
  });
  const fixture = (name: string) => ({ FIXTURE: fixtureText(name) });

  async function run(ctx: RunContext) {
    const handle = await executor().start(ctx);
    const events: RunEventData[] = [];
    for await (const event of handle.events) events.push(event);
    return { events, outcome: await handle.wait() };
  }

  test('detect', async () => {
    expect(await executor().detect()).toEqual({
      installed: true,
      version: '2.1.346',
      authenticated: true,
      detail: 'authMethod: claude.ai',
    });
    const missing = createClaudeCodeExecutor({ command: join(dir, 'nichts') });
    expect(await missing.detect()).toMatchObject({ installed: false });
    await expect(missing.start(context({}))).rejects.toThrow('nicht starten');
  });

  test('costs after resume are the difference', async () => {
    const first = await run(context(fixture('01-einfach')));
    expect(first.outcome).toMatchObject({ status: 'succeeded', exit_reason: null });
    const session = first.outcome.session_ref!;
    const second = await run(context(fixture('04-resume'), session));
    const total = (await parse('04-resume')).result!.totalCostUsd!;
    expect(second.outcome.usage!.cost_usd).toBeCloseTo(total - first.outcome.usage!.cost_usd!, 7);
    expect(ofType(second.events, 'usage')).toHaveLength(1);
  });

  test('errors and a missing result fail', async () => {
    expect((await run(context(fixture('10-fehler-auth')))).outcome).toMatchObject({
      status: 'failed',
      exit_reason: 'auth_failed',
      result: null,
    });
    expect((await run(context(fixture('12-abbruch-sigterm')))).outcome).toMatchObject({
      status: 'failed',
      exit_reason: 'no_result',
    });
  });

  test('cancel sends SIGINT and keeps the reported costs', async () => {
    const handle = await executor().start(context({ ...fixture('11-abbruch-sigint'), HANG: '1' }));
    // The first event shows that the stand-in listens for the signal.
    for await (const event of handle.events) {
      if (event.type === 'log') await handle.cancel();
    }
    const outcome = await handle.wait();
    expect(outcome).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
    expect(outcome.usage!.cost_usd).toBeGreaterThan(0);
  });

  test('project rules stay inside the work directory', async () => {
    const work = join(dir, 'work');
    await writeFile(join(dir, 'secret'), 'geheim');
    await symlink(join(dir, 'secret'), join(work, 'CLAUDE.md'));
    expect(await projectRules(work)).toBeNull();
    await writeFile(join(work, 'AGENTS.md'), 'Regel');
    expect(await projectRules(work)).toContain('Regel');
  });
});
