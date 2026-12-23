import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunEventData } from '@runlane/shared';
import type { RunContext } from '../executor.ts';
import { createExecutors } from './index.ts';
import { builtinTemplates, createTemplateExecutors } from './templates.ts';
import { createTemplateExecutor, parseModels } from './template-executor.ts';
import { OutputParser } from './template-parser.ts';
import { templateSchema, type CliTemplate } from './template.ts';

const FAKE = fileURLToPath(new URL('../testing/fake-cli.mjs', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const builtin = (id: string) => builtinTemplates().find((t) => t.id === id)!;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-tpl-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A built-in template that starts the fake CLI instead of the real program. */
const fake = (id: string, extra: Partial<CliTemplate> = {}) =>
  createTemplateExecutor(
    { ...builtin(id), command: FAKE, ...extra },
    { killGraceMs: 100, env: { PATH: process.env.PATH! }, optIns: { RUNLANE_GEMINI_YOLO: '1' } },
  );

const context = (over: Partial<RunContext> = {}, env: Record<string, string> = {}): RunContext => ({
  runId: 'r1',
  workdir: dir,
  prompt: 'Bitte bauen',
  mcpConfigPath: null,
  env: { PATH: process.env.PATH!, FAKE_REPORT: join(dir, 'report.json'), ...env },
  model: null,
  maxRuntimeMin: 5,
  maxCostUsd: null,
  display: 'headless',
  resumeSessionRef: null,
  ...over,
});

async function run(id: string, ctx: RunContext, extra: Partial<CliTemplate> = {}) {
  const handle = await fake(id, extra).start(ctx);
  const events: RunEventData[] = [];
  for await (const event of handle.events) events.push(event);
  return { events, outcome: await handle.wait() };
}

const report = async () =>
  JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as {
    args: string[];
    stdin: string;
    env: Record<string, string>;
    read: string | null;
  };

async function mcpConfig() {
  const file = join(dir, 'mcp.json');
  const server = { command: 'srv', args: ['-x'], env: { WERK_TOKEN: 'geheim' } };
  await writeFile(file, JSON.stringify({ mcpServers: { werkbank: server } }));
  return file;
}

describe('recorded output of the real CLIs', () => {
  const cases = [
    ['gemini-cli', 'gemini-cli-0.73.0.jsonl', 'list_directory'],
    ['codex-cli', 'codex-cli-0.177.3.jsonl', 'shell'],
    ['opencode', 'opencode-1.19.6.jsonl', 'bash'],
  ] as const;

  it.each(cases)('%s', async (id, file, tool) => {
    const { events, outcome } = await run(id, context({}, { FAKE_OUTPUT: fixture(file) }));
    expect(outcome).toMatchObject({
      status: 'succeeded',
      result: { summary: 'Hallo aus dem Fake.' },
      usage: { input_tokens: 22, output_tokens: 14 },
    });
    expect(outcome.session_ref).toBeTruthy();
    expect(events.find((e) => e.type === 'tool_call')).toMatchObject({ payload: { tool } });
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({
      payload: { is_error: false },
    });
  });
});

describe('cost limit without a cost report (HL-4)', () => {
  const warned = (events: RunEventData[]) =>
    events.some(
      (e) =>
        e.type === 'log' &&
        e.payload.level === 'warn' &&
        e.payload.message.includes('Kostenlimit greift nicht'),
    );

  it.each(['gemini-cli', 'codex-cli'])('%s says that only the time limit holds', async (id) => {
    const { events } = await run(id, context({ maxCostUsd: 5 }));
    expect(warned(events)).toBe(true);
  });

  it('stays quiet for a CLI that reports its cost', async () => {
    const { events } = await run('opencode', context({ maxCostUsd: 5 }));
    expect(warned(events)).toBe(false);
  });

  it('stays quiet without a cost limit', async () => {
    const { events } = await run('codex-cli', context({ maxCostUsd: null }));
    expect(warned(events)).toBe(false);
  });
});

describe('arguments', () => {
  it('passes the prompt on stdin and leaves out model and session', async () => {
    await run('gemini-cli', context({ model: 'auto' }));
    const call = await report();
    expect(call.stdin).toBe('Bitte bauen');
    expect(call.args).not.toContain('--model');
    expect(call.args).not.toContain('--resume');
  });

  it('adds model, session and the git folders of the worktree', async () => {
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q', dir]);
    await run('codex-cli', context({ model: 'gpt-x', resumeSessionRef: 'abc' }));
    const { args } = await report();
    expect(args.slice(-5)).toEqual(['--model', 'gpt-x', 'resume', 'abc', '-']);
    expect(args.join(' ')).toContain('.git/objects');
    expect(existsSync(join(dir, '.git', 'logs'))).toBe(true);
  });

  it('drops the git groups outside a repository', async () => {
    await run('codex-cli', context());
    expect((await report()).args).not.toContain('--add-dir');
  });

  it('rejects values that would be read as options', async () => {
    await expect(fake('opencode').start(context({ model: '--auto' }))).rejects.toThrow();
  });
});

describe('MCP', () => {
  it('gemini: settings file with references, restored afterwards', async () => {
    const settings = join(dir, '.gemini', 'settings.json');
    await mkdir(join(dir, '.gemini'));
    await writeFile(settings, '{"model":{}}');
    await run('gemini-cli', context({ mcpConfigPath: await mcpConfig() }, { FAKE_READ: settings }));
    const call = await report();
    expect(call.read).not.toContain('geheim');
    expect(JSON.parse(call.read!)).toMatchObject({
      model: {},
      mcpServers: { werkbank: { command: 'srv', env: { WERK_TOKEN: '$WB_MCP_0' } } },
    });
    expect(call.env.WB_MCP_0).toBe('geheim');
    expect(await readFile(settings, 'utf8')).toBe('{"model":{}}');
  });

  it('gemini: removes the folder it created', async () => {
    await run('gemini-cli', context({ mcpConfigPath: await mcpConfig() }));
    expect(existsSync(join(dir, '.gemini'))).toBe(false);
  });

  it('codex: overrides without secrets in the arguments', async () => {
    await run('codex-cli', context({ mcpConfigPath: await mcpConfig() }));
    const call = await report();
    expect(call.args).toContain('mcp_servers.werkbank.env_vars=["WERK_TOKEN"]');
    expect(call.args).toContain('mcp_servers.werkbank.default_tools_approval_mode="approve"');
    expect(call.args.join(' ')).not.toContain('geheim');
    expect(call.env.WERK_TOKEN).toBe('geheim');
  });

  it('opencode: configuration in the environment', async () => {
    await run('opencode', context({ mcpConfigPath: await mcpConfig() }));
    const config = JSON.parse((await report()).env.OPENCODE_CONFIG_CONTENT!);
    expect(config.mcp.werkbank).toMatchObject({ type: 'local', command: ['srv', '-x'] });
  });

  it('warns if a CLI has no MCP support', async () => {
    const { events } = await run('opencode', context({ mcpConfigPath: await mcpConfig() }), {
      mcp: false,
    });
    expect(events[0]).toMatchObject({ type: 'log', payload: { level: 'warn' } });
  });
});

describe('end of a run', () => {
  it('maps exit codes and reports stderr', async () => {
    const { events, outcome } = await run('gemini-cli', context({}, { FAKE_EXIT: '41' }));
    expect(outcome).toMatchObject({ status: 'failed', exit_reason: 'auth_required' });
    expect(events.at(-1)).toMatchObject({ payload: { level: 'error', message: 'kaputt' } });
  });

  it('fails without a result line', async () => {
    const { outcome } = await run('codex-cli', context());
    expect(outcome).toMatchObject({ status: 'failed', exit_reason: 'no_result' });
  });

  it('fails on a fatal error line despite exit 0', async () => {
    const file = join(dir, 'out.jsonl');
    await writeFile(file, '{"type":"error","sessionID":"s","error":{"name":"APIError"}}\n');
    const { outcome } = await run('opencode', context({}, { FAKE_OUTPUT: file }));
    expect(outcome).toMatchObject({ exit_reason: 'agent_error', session_ref: 's' });
  });

  it('reports a missing program', async () => {
    const { outcome } = await run('opencode', context(), { command: join(dir, 'gibt-es-nicht') });
    expect(outcome).toMatchObject({ status: 'failed', exit_reason: 'spawn_failed' });
  });

  it('cancels a CLI that ignores SIGINT', async () => {
    const handle = await fake('opencode').start(context({}, { FAKE_HANG: '1' }));
    await handle.sendInput('hallo');
    await handle.cancel();
    expect(await handle.wait()).toMatchObject({ status: 'cancelled', result: null });
  });
});

it('adds up usage and omits tokens of resumed codex sessions', () => {
  const parser = new OutputParser(builtin('codex-cli'), true, () => {});
  parser.line('{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":2}}');
  expect(parser.usage).toBeNull();
  expect(parser.done).toBe(true);
});

describe('detection and models', () => {
  it('detects version and login', async () => {
    expect(await fake('codex-cli').detect()).toEqual({
      installed: true,
      version: '1.2.3',
      authenticated: false,
    });
    const missing = await fake('codex-cli', { command: join(dir, 'nichts') }).detect();
    expect(missing.installed).toBe(false);
  });

  it('lists models from the CLI, or only auto', async () => {
    expect((await fake('opencode').models()).map((m) => m.id)).toEqual([
      'auto',
      'acme/small',
      'acme/large',
    ]);
    const missing = fake('opencode', { command: join(dir, 'nichts') });
    expect((await missing.models()).map((m) => m.id)).toEqual(['auto']);
  });

  it('reads the JSON catalogue of codex', () => {
    const json = JSON.stringify({
      models: [
        { slug: 'a', display_name: 'A', visibility: 'list' },
        { slug: 'b', visibility: 'hide' },
      ],
    });
    expect(parseModels(builtin('codex-cli').models, json)).toEqual([{ id: 'a', label: 'A' }]);
  });
});

describe('own templates', () => {
  const own = { id: 'mein-agent', label: 'Mein Agent', command: FAKE, args: [], output: 'text' };

  it('loads them from <data>/executors without code and skips broken ones', async () => {
    await mkdir(join(dir, 'executors'));
    const write = (name: string, value: unknown) =>
      writeFile(join(dir, 'executors', name), JSON.stringify(value));
    await write('mein.json', own);
    await write('kaputt.json', { id: 'kaputt' });
    await write('fake.json', { ...own, id: 'fake' });
    await write('opencode.json', { ...own, id: 'opencode' });
    const warnings: string[] = [];
    const executors = createTemplateExecutors({
      dataDir: dir,
      reserved: ['fake'],
      warn: (message) => warnings.push(message),
    });
    expect(executors.map((e) => e.id)).toEqual([
      'gemini-cli',
      'codex-cli',
      'opencode',
      'mein-agent',
    ]);
    expect(warnings).toHaveLength(2);
    expect(createExecutors({ dataDir: dir }).map((e) => e.id)).toContain('mein-agent');
  });

  it('runs a text template', async () => {
    const file = join(dir, 'out.txt');
    await writeFile(file, 'eins\n\u001b[32mzwei\u001b[0m');
    const executor = createTemplateExecutor(templateSchema.parse(own));
    const handle = await executor.start(context({}, { FAKE_OUTPUT: file }));
    expect(await handle.wait()).toMatchObject({
      status: 'succeeded',
      result: { summary: 'eins\nzwei' },
    });
  });
});

describe('unsandboxed templates (AP 6.7)', () => {
  it('gemini does not start without the opt-in of the runner owner', async () => {
    const executor = createTemplateExecutor(
      { ...builtin('gemini-cli'), command: FAKE },
      { env: { PATH: process.env.PATH! }, optIns: {} },
    );
    await expect(executor.start(context())).rejects.toThrow('RUNLANE_GEMINI_YOLO=1');
    expect(existsSync(join(dir, 'report.json'))).toBe(false);
  });

  it('no other built-in template needs it', () => {
    expect(
      builtinTemplates()
        .filter((t) => t.opt_in)
        .map((t) => t.id),
    ).toEqual(['gemini-cli']);
  });
});
