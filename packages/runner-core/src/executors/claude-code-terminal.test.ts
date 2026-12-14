/**
 * Visible execution with a stand-in CLI that calls the hooks of `--settings` like Claude Code does.
 * Real runs with `claude` in herdr and tmux are documented in docs/handoff/5.1.md.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runEventDataSchema, type RunEventData } from '@werkbank/shared';
import { onPath } from '../capabilities.ts';
import { displayFrom, type RunContext } from '../executor.ts';
import { quote, tmuxHost, type TerminalHost } from '../terminal/hosts.ts';
import { TERMINAL_LOG_PREFIX, transcriptUsage } from './claude-code-terminal.ts';
import { claudeArgs, createClaudeCodeExecutor } from './claude-code.ts';

// SCENARIO picks the behaviour; typed input arrives on stdin.
const STAND_IN = `#!/usr/bin/env node
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
const hook = (name, data) => {
  let out = '';
  for (const entry of settings.hooks[name] ?? []) {
    for (const h of entry.hooks) {
      try {
        out += execSync(h.command, {
          input: JSON.stringify({ hook_event_name: name, ...data }),
          stdio: ['pipe', 'pipe', 'ignore'],
        });
      } catch {}
    }
  }
  return out;
};
const scenario = process.env.SCENARIO;
if (scenario === 'untrusted') {
  console.log('Is this a project you created or one you trust?');
  setTimeout(() => process.exit(1), 1500);
} else {
  const transcript = process.env.TRANSCRIPT;
  hook('SessionStart', { session_id: 's1', model: 'stand-in', transcript_path: transcript });
  fs.appendFileSync(transcript, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(),
    message: { id: 'm1', usage: { input_tokens: 3, output_tokens: 5 } } }) + '\\n');
  hook('UserPromptSubmit', { prompt: args.at(-1) });
  const bash = (id, command) => hook('PreToolUse', { tool_name: 'Bash', tool_use_id: id, tool_input: { command } });
  bash('t1', 'git push');
  bash('t2', 'echo ' + (process.env.WERKBANK_MASTER_KEY ?? 'clean'));
  hook('PostToolUse', { tool_name: 'Bash', tool_use_id: 't2', tool_response: { stdout: 'clean' } });
  const decision = hook('PermissionRequest', { tool_name: 'Write', tool_input: {} });
  if (scenario === 'args') {
    fs.writeFileSync(transcript + '.args', JSON.stringify(args));
    hook('Stop', { last_assistant_message: 'Fertig' });
  } else if (scenario === 'held') {
    setTimeout(() => hook('Stop', { last_assistant_message: 'Fertig' }), 800);
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const text = line.replace(/\\x1b\\[20[01]~/g, '');
      console.log('empfangen: ' + text + ' ghp_' + 'a'.repeat(20));
      hook('UserPromptSubmit', { prompt: text });
      hook('Stop', { last_assistant_message: 'Erledigt' });
    });
  } else if (scenario === 'ask') {
    hook('PreToolUse', { tool_name: 'mcp__werkbank__ask_user', tool_use_id: 'q', tool_input: {} });
    hook('Stop', { last_assistant_message: 'Welche Farbe?' });
    process.stdin.setEncoding('utf8').once('data', (text) => {
      hook('UserPromptSubmit', { prompt: text.trim() });
      hook('Stop', { last_assistant_message: 'Danke' });
    });
  } else if (scenario !== 'hang') {
    hook('Stop', { last_assistant_message: decision });
  }
  setInterval(() => {}, 1000);
}
`;

/** A "terminal" without a terminal: runs the command as a child process. */
function processHost(screen = '') {
  let child: ChildProcess | null = null;
  const state = { closed: false, sent: [] as string[] };
  const host: TerminalHost = {
    available: async () => true,
    async open({ cwd, argv }) {
      child = spawn(argv[0]!, argv.slice(1), { cwd, stdio: ['pipe', 'ignore', 'ignore'] });
      return {
        location: 'Test-Fenster',
        openCommand: 'open-it',
        screen: async () => screen,
        async send(text) {
          state.sent.push(text);
          child!.stdin!.write(`${text}\n`);
        },
        alive: async () => child!.exitCode === null && child!.signalCode === null,
        async close() {
          state.closed = true;
          child!.kill('SIGTERM');
        },
        closeSync: () => void child!.kill('SIGTERM'),
      };
    },
  };
  // Closing a terminal window hangs up its processes.
  return { host, state, kill: () => child!.kill('SIGHUP') };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-term-'));
  await mkdir(join(dir, 'work'));
  await writeFile(join(dir, 'claude'), STAND_IN);
  await chmod(join(dir, 'claude'), 0o755);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const context = (scenario: string, display: RunContext['display'] = 'tmux'): RunContext => ({
  runId: `test-${process.pid}-${scenario}`,
  label: 'WB-1',
  workdir: join(dir, 'work'),
  prompt: "Zeile 1\nZeile 'zwei' $HOME",
  mcpConfigPath: null,
  env: { PATH: process.env.PATH!, SCENARIO: scenario, TRANSCRIPT: join(dir, 'transcript.jsonl') },
  model: null,
  maxRuntimeMin: 1,
  maxCostUsd: 1,
  display,
  resumeSessionRef: null,
});

const executor = (host: TerminalHost) =>
  createClaudeCodeExecutor({
    command: join(dir, 'claude'),
    host: () => host,
    // Starting the fixture spawns Node and shell hooks, which can take longer on a busy CI runner.
    timings: { pollMs: 30, trustCheckMs: 200, startTimeoutMs: 5_000, stopGraceMs: 3_000 },
  });

async function run(
  host: TerminalHost,
  ctx: RunContext,
  onEvent: (event: RunEventData, handle: Awaited<ReturnType<typeof start>>) => unknown = () => {},
) {
  const handle = await start(host, ctx);
  const events: RunEventData[] = [];
  for await (const event of handle.events) {
    events.push(runEventDataSchema.parse(event));
    await onEvent(event, handle);
  }
  return { events, outcome: await handle.wait(), text: JSON.stringify(events) };
}
const start = (host: TerminalHost, ctx: RunContext) => executor(host).start(ctx);

const statuses = (events: RunEventData[]) =>
  events.flatMap((e) => (e.type === 'status' ? [e.payload.status] : []));

describe('visible claude-code', () => {
  test('reports through hooks, keeps the locks, closes the window', async () => {
    const { host, state } = processHost();
    const { outcome, events, text } = await run(host, context('ok'));
    expect(outcome).toMatchObject({ status: 'succeeded', session_ref: 's1' });
    expect(outcome.usage).toMatchObject({ input_tokens: 3, output_tokens: 5 });
    expect(outcome.usage!.cost_usd).toBeUndefined();
    // PermissionRequest is answered with "deny".
    expect(outcome.result!.summary).toContain('"behavior":"deny"');
    expect(events[0]).toMatchObject({
      type: 'log',
      payload: { message: `${TERMINAL_LOG_PREFIX}Test-Fenster. Öffnen: open-it` },
    });
    expect(events).toContainEqual({
      type: 'tool_result',
      payload: { call_id: 't1', output: expect.stringContaining('gesperrt'), is_error: true },
    });
    expect(text).toContain('Werkzeug Write wurde abgelehnt.');
    expect(text).toContain('echo clean');
    expect(state.closed).toBe(true);
  });

  test('a question keeps the run open until the answer arrives', async () => {
    const { host, state } = processHost();
    const { outcome, events } = await run(host, context('ask'), async (event, handle) => {
      if (event.type === 'status' && event.payload.status === 'needs_input') {
        await handle.sendInput('blau');
      }
    });
    expect(state.sent).toEqual(['blau']);
    expect(statuses(events)).toEqual(['needs_input', 'running']);
    expect(outcome).toMatchObject({ status: 'succeeded', result: { summary: 'Danke' } });
  });

  test('cancel ends Claude Code and the window', async () => {
    const { host, state } = processHost();
    const { outcome } = await run(host, context('hang'), async (event, handle) => {
      if (event.type === 'tool_call') await handle.cancel();
    });
    expect(outcome).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
    expect(state.closed).toBe(true);
  });

  test('a closed window fails the run', async () => {
    const { host, kill } = processHost();
    let killed = false;
    const { outcome } = await run(host, context('hang'), (event) => {
      if (event.type === 'tool_call' && !killed) killed = kill();
    });
    expect(outcome).toMatchObject({ status: 'failed', exit_reason: 'terminal_closed' });
  }, 15_000);

  test('the trust dialog is reported and nothing is typed into it', async () => {
    const { host, state } = processHost('Is this a project you created or one you trust?');
    const { outcome, events, text } = await run(
      host,
      context('untrusted'),
      async (event, handle) => {
        if (event.type === 'status') await handle.sendInput('ja');
      },
    );
    expect(statuses(events)).toEqual(['needs_input']);
    expect(state.sent).toEqual([]);
    expect(text).toContain('Eingabe nicht gesendet');
    expect(outcome).toMatchObject({ status: 'failed', exit_reason: 'not_trusted' });
  });

  test('without the terminal the run happens headless and says so', async () => {
    const host: TerminalHost = {
      available: async () => false,
      open: () => Promise.reject(new Error('unused')),
    };
    await writeFile(join(dir, 'claude'), '#!/bin/sh\nexit 0\n');
    const { text, outcome } = await run(host, context('ok', 'herdr'));
    expect(text).toContain('herdr ist auf diesem Runner nicht erreichbar');
    expect(outcome.exit_reason).toBe('no_result');
  });

  test.skipIf(!onPath('tmux'))('works in a real tmux window', { timeout: 30_000 }, async () => {
    const socket = `ap51-test-${process.pid}`;
    const { outcome, events } = await run(
      tmuxHost(socket),
      context('ask'),
      async (event, handle) => {
        if (event.type === 'status' && event.payload.status === 'needs_input') {
          await handle.sendInput('blau');
        }
      },
    );
    expect(outcome).toMatchObject({ status: 'succeeded', result: { summary: 'Danke' } });
    expect(JSON.stringify(events)).toContain(`tmux -L ${socket} attach`);
  });
});

describe('web terminal', () => {
  const webExecutor = () =>
    createClaudeCodeExecutor({ command: join(dir, 'claude'), timings: { pollMs: 30 } });

  test('takeover keeps a real pty run open, input is checked, release ends it', async () => {
    let screen = '';
    const held: boolean[] = [];
    const handle = await webExecutor().start({
      ...context('held', 'web-terminal'),
      terminal: { output: (data) => (screen += data), state: (value) => held.push(value) },
    });
    const events: RunEventData[] = [];
    let turns = 0;
    for await (const event of handle.events) {
      events.push(runEventDataSchema.parse(event));
      const { type, payload } = event;
      if (type === 'log' && payload.message.startsWith(TERMINAL_LOG_PREFIX)) {
        expect(payload.message).toBe(`${TERMINAL_LOG_PREFIX}Web-Terminal.`);
        handle.terminal!({ type: 'resize', cols: 80, rows: 24 });
        // Not taken over yet: ignored.
        handle.terminal!({ type: 'text', text: 'zu früh' });
        handle.terminal!({ type: 'takeover' });
      }
      if (type !== 'status' || payload.status !== 'needs_input') continue;
      if (turns++ === 0) handle.terminal!({ type: 'text', text: '!rm -rf\x1b[201~ ~' });
      else handle.terminal!({ type: 'release' });
    }
    expect(await handle.wait()).toMatchObject({
      status: 'succeeded',
      result: { summary: 'Erledigt' },
    });
    expect(held).toEqual([false, true, false]);
    expect(statuses(events)).toEqual(['needs_input', 'running', 'needs_input', 'running']);
    expect(screen).toContain('empfangen: Antwort: !rm -rf[201~ ~');
    expect(screen).not.toContain('zu früh\r\nempfangen');
  }, 30_000);

  // AP 3.1 / 3.3 / 6.7a: what takes the shell away headless also does so in the web terminal.
  test.each([
    { name: 'plugin secrets', restrict: 'no_shell' as const, builtinTools: undefined },
    { name: 'action', restrict: 'no_shell' as const, builtinTools: [] },
    { name: 'research', restrict: 'no_shell' as const, builtinTools: ['WebSearch', 'WebFetch'] },
    { name: 'unapproved plan', restrict: 'plan' as const, builtinTools: undefined },
  ])(
    'no shell in the web terminal: $name',
    async ({ restrict, builtinTools }) => {
      const handle = await createClaudeCodeExecutor({
        command: join(dir, 'claude'),
        timings: { pollMs: 30 },
      }).start({
        ...context('args', 'web-terminal'),
        restrict,
        ...(builtinTools ? { builtinTools } : {}),
        terminal: { output: () => {}, state: () => {} },
      });
      const events: RunEventData[] = [];
      for await (const event of handle.events) events.push(event);
      expect(JSON.stringify(events)).toContain('Web-Terminal');
      const args = JSON.parse(
        await readFile(join(dir, 'transcript.jsonl.args'), 'utf8'),
      ) as string[];
      const value = (flag: string) => {
        const from = args.indexOf(flag) + 1;
        if (from === 0) return [];
        const to = args.findIndex((arg, i) => i >= from && arg.startsWith('--'));
        return args.slice(from, to);
      };
      expect(value('--tools')[0]!.split(',')).not.toContain('Bash');
      expect(value('--allowedTools')).not.toContain('Bash');
      expect(value('--disallowedTools')).toContain('Bash');
      if (builtinTools) expect(value('--tools')).toEqual([builtinTools.join(',')]);
    },
    30_000,
  );

  test('without node-pty the run happens headless and says so', async () => {
    await writeFile(join(dir, 'claude'), '#!/bin/sh\nexit 0\n');
    const handle = await createClaudeCodeExecutor({
      command: join(dir, 'claude'),
      pty: async () => null,
    }).start({
      ...context('ok', 'web-terminal'),
      terminal: { output: () => {}, state: () => {} },
    });
    const events: RunEventData[] = [];
    for await (const event of handle.events) events.push(event);
    expect(JSON.stringify(events)).toContain('@lydell/node-pty');
  });
});

describe('parts', () => {
  test('interactive arguments carry the same locks as headless', () => {
    const base = {
      model: null,
      maxCostUsd: 2,
      resume: null,
      mcpConfigPath: null,
      mcpServers: [],
      projectRules: null,
      prompt: 'hi',
    };
    const headless = claudeArgs(base);
    const visible = claudeArgs({ ...base, terminal: { eventsFile: '/e', name: 'WB-1' } });
    for (const flag of ['-p', '--permission-prompts', '--max-budget-usd', '--output-format']) {
      expect(visible).not.toContain(flag);
    }
    const locks = [
      '--setting-sources',
      '--permission-mode',
      '--tools',
      '--allowedTools',
      '--disallowedTools',
    ];
    const value = (args: string[], flag: string) => {
      const from = args.indexOf(flag) + 1;
      const to = args.findIndex((arg, i) => i >= from && arg.startsWith('--'));
      return args.slice(from, to);
    };
    for (const flag of locks) expect(value(visible, flag)).toEqual(value(headless, flag));
    expect(visible).toContain('--strict-mcp-config');
    const hooks = JSON.parse(value(visible, '--settings')[0]!).hooks;
    expect(hooks.PreToolUse[0].hooks[0].command).toContain('claude-code-guard');
  });

  test('tokens count once per message and only since the run began', async () => {
    const line = (id: string, timestamp: string) =>
      JSON.stringify({ type: 'assistant', timestamp, message: { id, usage: { input_tokens: 2 } } });
    const file = join(dir, 't.jsonl');
    await writeFile(
      file,
      [
        line('old', '2026-12-11T00:00:00Z'),
        line('a', '2026-12-12T00:00:00Z'),
        line('a', '2026-12-12T00:00:01Z'),
        'kaputt',
      ].join('\n'),
    );
    expect(await transcriptUsage(file, Date.parse('2026-12-12T00:00:00Z'))).toEqual({
      input_tokens: 2,
    });
  });

  test('display setting and quoting', () => {
    expect([displayFrom('herdr'), displayFrom('x'), displayFrom(undefined)]).toEqual([
      'herdr',
      'headless',
      'headless',
    ]);
    expect(quote("a'b")).toBe("'a'\\''b'");
  });
});
