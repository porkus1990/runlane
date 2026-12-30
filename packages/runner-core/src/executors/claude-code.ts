/**
 * Executor `claude-code` (PLAN 6.3): headless here (AP 2.3), visible in herdr, tmux (AP 5.1) or the
 * web terminal (AP 5.2) in `claude-code-terminal.ts`. All use the same arguments for the locks.
 *
 * Flags checked against `claude --help` and real runs of Claude Code 2.1.346 (12.12.2026):
 * - `--setting-sources ""`: no user/project/local settings, so no hooks of the repository (with
 *   `project` they run without any trust prompt). The repository's CLAUDE.md is then not loaded
 *   either, so it is passed with `--append-system-prompt`.
 * - `--strict-mcp-config`: only the servers of `--mcp-config`, never the repository's `.mcp.json`.
 * - `--tools`: the only built-in tools (no PushNotification, SendMessage, Cron…, subagents).
 * - `--permission-mode acceptEdits` + `--permission-prompts none`: file tools work inside the work
 *   directory, everything else that would ask is denied. Read/Edit/Write must therefore not be
 *   listed in `--allowedTools`, which would allow them everywhere. Bash is not confined.
 * - `--` before the prompt, because several flags take more than one value.
 * - `--max-budget-usd` counts per call; `total_cost_usd` is cumulative per session.
 *
 * Login: the CLI's own login on the runner or `ANTHROPIC_API_KEY`. No claude.ai token ever comes
 * from the server (D-08). `--bare` is not used because it cannot read that login.
 */
import { systemLog } from '@runlane/shared';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { RunEventData } from '@runlane/shared';
import { AsyncQueue } from '../async-queue.ts';
import { agentEnv } from '../env.ts';
import type { Executor, RunContext, RunHandle, RunOutcome } from '../executor.ts';
import { exec } from '../process.ts';
import { applyAgentLimits } from '../resources.ts';
import { terminalHost, type TerminalHost, type TerminalKind } from '../terminal/hosts.ts';
import { loadPty, ptyHost, type PtyModule } from '../terminal/pty.ts';
import { startInTerminal, terminalHooks, type TerminalTimings } from './claude-code-terminal.ts';
import { ClaudeStreamParser, failureReason } from './claude-code-stream.ts';

export const VERIFIED_VERSION = '2.1.346';

export const TOOLS = [
  'Bash',
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'ToolSearch',
];
/** Read-only runs: reading stays inside the work directory (checked with 2.1.346, incl. links). */
export const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep'];
/** Allowed without asking; the file tools come from `acceptEdits` and stay in the work directory. */
const ALLOWED = ['Bash', 'WebFetch', 'WebSearch', 'ToolSearch'];
export const DENIED = [
  'Bash(git push)',
  'Bash(git push:*)',
  'Bash(git * push)',
  'Bash(git * push *)',
  'Bash(gh:*)',
  // Environment of other processes, e.g. plugin servers. Outside the work directory anyway.
  'Read(//proc/**)',
  // Already missing from `--tools`; repeated in case a later version ignores that.
  'PushNotification',
  'SendMessage',
  'CronCreate',
  'CronDelete',
  'ScheduleWakeup',
  'RemoteTrigger',
];

/** Built-in tools taken away by the approval level (PLAN 7.4) or for secrets (AP 6.7a). */
const WITHHELD = {
  plan: ['Bash', 'Edit', 'Write', 'NotebookEdit'],
  every_step: ['Bash', 'WebFetch', 'WebSearch'],
  no_shell: ['Bash'],
};

const SELF = fileURLToPath(import.meta.url);
/** In the single-file build the bundle itself is the hook (`guard-hook`, apps/runner/src/bin.ts). */
const GUARD = SELF.endsWith('claude-code.ts')
  ? [fileURLToPath(new URL('./claude-code-guard.ts', import.meta.url))]
  : [SELF, 'guard-hook'];
const MAX_RULES_BYTES = 64 * 1024;
/** Longer prompts go to stdin: a single argument is limited to 128 KiB on Linux. */
const MAX_ARG_BYTES = 100 * 1024;

/**
 * Environment of the CLI: without the variables of a surrounding Claude Code or herdr session
 * (spike S-4), with git set up so that pushing fails.
 */
export function claudeEnv(
  base: Record<string, string>,
  runnerEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    const keep = /^CLAUDE_(CONFIG_DIR$|CODE_OAUTH_TOKEN$|CODE_USE_|CODE_GIT_BASH_PATH$)/.test(key);
    if (!keep && /^(CLAUDECODE$|CLAUDE_|HERDR_|AI_AGENT$|SSH_AUTH_SOCK$)/.test(key)) continue;
    env[key] = value;
  }
  // D-08: a subscription token is only used if the owner set it on the runner itself.
  if (env.CLAUDE_CODE_OAUTH_TOKEN !== runnerEnv.CLAUDE_CODE_OAUTH_TOKEN) {
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
  }
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GH_CONFIG_DIR = join(tmpdir(), 'runlane-no-gh');

  const scratch = `${(env.TMPDIR || tmpdir()).replace(/\/+$/, '')}/`;
  // `pushInsteadOf` rewrites push addresses only, so fetching keeps working. The empty
  // `credential.helper` resets the helpers of the user's git configuration.
  const config: [string, string][] = [
    ...['https://', 'http://', 'ssh://', 'git://', 'file://', 'git@', '/', '.'].map(
      (prefix): [string, string] => ['url.runlane-push-gesperrt://.pushInsteadOf', prefix],
    ),
    // The longest prefix wins: tests of a project may push to repositories of their own in the
    // temporary folder, nothing leaves the machine there.
    [`url.${scratch}.pushInsteadOf`, scratch],
    ['credential.helper', ''],
  ];
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(config.length);
  return env;
}

export interface ClaudeArgs {
  model: string | null;
  maxCostUsd: number | null;
  resume: string | null;
  mcpConfigPath: string | null;
  mcpServers: string[];
  projectRules: string | null;
  readOnly?: boolean;
  /** Allows the one MCP tool that hands in the result (review). */
  reportOnly?: boolean;
  restrict?: RunContext['restrict'];
  /** `null`: the prompt is written to stdin. */
  prompt: string | null;
  /** Restricts the built-in tools (runs without a repository); all of them are then allowed. */
  builtinTools?: readonly string[] | undefined;
  /** Visible in a terminal: interactive, hooks report into this file. */
  terminal?: { eventsFile: string; name: string };
}

export function claudeArgs(options: ClaudeArgs): string[] {
  const hook = {
    type: 'command',
    command: [process.execPath, ...GUARD].map((part) => JSON.stringify(part)).join(' '),
  };
  const withheld = options.restrict ? WITHHELD[options.restrict] : [];
  const kept = (tool: string) => !withheld.includes(tool);
  const { terminal } = options;
  const hooks = terminal
    ? terminalHooks(hook, terminal.eventsFile)
    : { PreToolUse: [{ matcher: 'Bash', hooks: [hook] }] };
  // A read-only run allows nothing beyond its `--tools`.
  const allowed = options.readOnly
    ? options.reportOnly
      ? ['mcp__werkbank__report_result']
      : []
    : [
        ...(options.builtinTools ?? ALLOWED).filter(kept),
        ...options.mcpServers.map((name) => `mcp__${name}`),
      ];
  const args = [
    ...(terminal ? [] : ['-p', '--output-format', 'stream-json', '--verbose']),
    '--setting-sources',
    '',
    '--settings',
    JSON.stringify({ hooks }),
    '--strict-mcp-config',
    '--no-chrome',
    '--disable-slash-commands',
    '--permission-mode',
    options.readOnly ? 'dontAsk' : options.restrict === 'plan' ? 'default' : 'acceptEdits',
    // Only for `-p`; visible runs deny with the `PermissionRequest` hook.
    ...(terminal ? [] : ['--permission-prompts', 'none']),
    '--tools',
    // `claude --help`: "" disables all built-in tools.
    (options.readOnly ? READ_ONLY_TOOLS : (options.builtinTools ?? TOOLS)).filter(kept).join(','),
    // Takes at least one value.
    ...(allowed.length > 0 ? ['--allowedTools', ...allowed] : []),
    '--disallowedTools',
    ...DENIED,
    ...withheld,
  ];
  if (options.model && options.model !== 'auto') args.push('--model', options.model);
  if (terminal) args.push('--name', terminal.name);
  // Only for `-p`.
  if (options.maxCostUsd !== null && !terminal)
    args.push('--max-budget-usd', String(options.maxCostUsd));
  if (options.resume) args.push('--resume', options.resume);
  if (options.mcpConfigPath) args.push('--mcp-config', options.mcpConfigPath);
  if (options.projectRules) args.push('--append-system-prompt', options.projectRules);
  if (options.prompt !== null) args.push('--', options.prompt);
  return args;
}

/** CLAUDE.md (or AGENTS.md) of the repository; links that leave the work directory are ignored. */
export async function projectRules(workdir: string): Promise<string | null> {
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    try {
      const root = await realpath(workdir);
      const file = await realpath(join(root, name));
      const inside = relative(root, file);
      if (inside === '..' || inside.startsWith(`..${sep}`)) continue;
      const content = (await readFile(file)).subarray(0, MAX_RULES_BYTES).toString('utf8');
      if (content.trim()) return `Projektregeln aus ${name} des Repositorys:\n\n${content}`;
    } catch {
      // not there
    }
  }
  return null;
}

async function mcpServerNames(path: string | null): Promise<string[]> {
  if (!path) return [];
  const config = JSON.parse(await readFile(path, 'utf8')) as { mcpServers?: object };
  // Names with other characters would be split into several rules.
  return Object.keys(config.mcpServers ?? {}).filter((name) => /^[\w.-]+$/.test(name));
}

/**
 * Cost total per session, to report the difference after `--resume`. It lives next to Claude's
 * sessions, so both are kept or lost together.
 */
export function costFile(env: Record<string, string>, sessionId: string): string | null {
  if (!/^[\w-]+$/.test(sessionId)) return null;
  const home = env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? homedir(), '.claude');
  return join(home, 'runlane-costs', sessionId);
}

export async function readCost(file: string | null): Promise<number | null> {
  if (!file) return null;
  const value = Number(await readFile(file, 'utf8').catch(() => ''));
  return value > 0 ? value : null;
}

/** Agents still running when the runner process ends are killed with their process group. */
const running = new Set<ChildProcess>();
let exitHook = false;

function signal(child: ChildProcess, name: NodeJS.Signals, group: boolean): void {
  try {
    if (group && process.platform !== 'win32' && child.pid) process.kill(-child.pid, name);
    else child.kill(name);
  } catch {
    // already gone
  }
}

export interface ClaudeCodeOptions {
  /** Program to start; tests use a stand-in. */
  command?: string;
  /** Time after SIGINT before SIGTERM, and after that before SIGKILL. */
  stopGraceMs?: number;
  /** herdr or tmux; tests use a stand-in. */
  host?: (kind: TerminalKind) => TerminalHost;
  /** node-pty of the web terminal; `null` if it is not installed. */
  pty?: () => Promise<PtyModule | null>;
  timings?: Partial<TerminalTimings>;
}

export function createClaudeCodeExecutor(options: ClaudeCodeOptions = {}): Executor {
  const command = options.command ?? 'claude';
  const grace = options.stopGraceMs ?? 10_000;

  return {
    id: 'claude-code',
    restrictsTools: true,

    async detect() {
      const run = { env: claudeEnv(agentEnv(process.env)), timeoutMs: 20_000 };
      let version: string | null;
      try {
        const out = await exec(command, ['--version'], run);
        if (out.code !== 0) throw new Error(out.stderr);
        version = /\d+\.\d+\.\d+/.exec(out.stdout)?.[0] ?? null;
      } catch {
        return { installed: false, version: null, authenticated: false };
      }
      try {
        const out = await exec(command, ['auth', 'status', '--json'], run);
        const status = JSON.parse(out.stdout) as { loggedIn?: boolean; authMethod?: string };
        const method = status.authMethod ?? 'unbekannt';
        return {
          installed: true,
          version,
          authenticated: status.loggedIn ?? method !== 'none',
          detail: `authMethod: ${method}`,
        };
      } catch {
        return { installed: true, version, authenticated: null };
      }
    },

    // Aliases named by `claude --help`; `haiku` checked with real runs. Tiers for `auto`: see
    // https://code.claude.com/docs/en/model-config (read 12.12.2026): `haiku` is the fast one.
    // The strong tier is `opus`, not the more expensive `fable` (cost). Changeable in the settings.
    models: async () => [
      { id: 'auto', label: 'Automatisch' },
      { id: 'fable', label: 'Fable' },
      { id: 'opus', label: 'Opus', tier: 'strong' },
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'haiku', label: 'Haiku', tier: 'small' },
    ],

    async start(ctx) {
      // Read-only runs are always headless: there is nothing to watch or type.
      if (ctx.display === 'headless' || ctx.readOnly) return start(ctx, command, grace);
      let reason = systemLog('warn', 'log.no_terminal_display', { display: ctx.display });
      if (ctx.display === 'herdr' || ctx.display === 'tmux') {
        const host = (options.host ?? terminalHost)(ctx.display);
        if (await host.available()) return visible(ctx, command, host, options.timings);
        reason = systemLog('warn', 'log.no_terminal_host', { display: ctx.display });
      }
      if (ctx.display === 'web-terminal' && ctx.terminal) {
        const pty = await (options.pty ?? loadPty)();
        const host = pty && ptyHost(pty, ctx.terminal.output);
        if (host) return visible(ctx, command, host, options.timings);
        reason = systemLog('warn', 'log.no_terminal_pty');
      }
      return start(ctx, command, grace, reason);
    },
  };
}

async function visible(
  ctx: RunContext,
  command: string,
  host: TerminalHost,
  timings: Partial<TerminalTimings> | undefined,
): Promise<RunHandle> {
  // The prompt is an argument: there is no stdin to write it to.
  if (Buffer.byteLength(ctx.prompt) > MAX_ARG_BYTES) {
    throw new Error('Der Prompt ist für die sichtbare Ausführung zu lang (über 100 KiB).');
  }
  const base = {
    model: ctx.model,
    maxCostUsd: ctx.maxCostUsd,
    resume: ctx.resumeSessionRef,
    mcpConfigPath: ctx.mcpConfigPath,
    mcpServers: await mcpServerNames(ctx.mcpConfigPath),
    projectRules: await projectRules(ctx.workdir),
    restrict: ctx.restrict,
    prompt: ctx.prompt,
    builtinTools: ctx.builtinTools,
  };
  return startInTerminal(ctx, {
    host,
    command,
    env: claudeEnv(ctx.env),
    args: (eventsFile) =>
      claudeArgs({ ...base, terminal: { eventsFile, name: ctx.label ?? ctx.runId } }),
    ...(timings ? { timings } : {}),
  });
}

async function start(
  ctx: RunContext,
  command: string,
  grace: number,
  notice?: RunEventData,
): Promise<RunHandle> {
  const env = claudeEnv(ctx.env);
  const resume = ctx.resumeSessionRef;
  const previousCost = resume ? await readCost(costFile(env, resume)) : null;
  const tooLong = Buffer.byteLength(ctx.prompt) > MAX_ARG_BYTES;
  const args = claudeArgs({
    model: ctx.model,
    maxCostUsd: ctx.maxCostUsd,
    resume,
    mcpConfigPath: ctx.mcpConfigPath,
    mcpServers: await mcpServerNames(ctx.mcpConfigPath),
    // A read-only run reads these files itself; they do not become instructions.
    projectRules: ctx.readOnly ? null : await projectRules(ctx.workdir),
    readOnly: ctx.readOnly ?? false,
    reportOnly: ctx.reportOnly ?? false,
    restrict: ctx.restrict,
    prompt: tooLong ? null : ctx.prompt,
    builtinTools: ctx.builtinTools,
  });

  // HL-10: optional resource limits; warnings are logged into the run once the queue exists.
  const limitWarnings: string[] = [];
  const launch = applyAgentLimits(command, args, (message) => limitWarnings.push(message));
  const child = spawn(launch.command, launch.args, {
    cwd: ctx.workdir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', (error) =>
      reject(new Error(`Claude Code lässt sich nicht starten: ${error.message}`)),
    );
  });
  child.on('error', () => {});
  running.add(child);
  if (child.pid) ctx.onSpawn?.(child.pid);
  if (!exitHook) {
    exitHook = true;
    process.on('exit', () => running.forEach((c) => signal(c, 'SIGKILL', true)));
  }
  child.stdin.on('error', () => {});
  child.stdin.end(tooLong ? ctx.prompt : undefined);

  const events = new AsyncQueue<RunEventData>();
  if (notice) events.push(notice);
  for (const message of limitWarnings) events.push(warn(message));
  const parser = new ClaudeStreamParser();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d) => (stderr = (stderr + d).slice(-4000)));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => parser.push(line).forEach((event) => events.push(event)));
  const linesRead = new Promise<void>((resolve) => lines.once('close', resolve));

  let cancelled = false;
  const timers: NodeJS.Timeout[] = [];

  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      // Nothing the agent left in the background survives the run; it would also hold the pipes.
      signal(child, 'SIGKILL', true);
      running.delete(child);
      timers.push(setTimeout(() => child.stdout.destroy(), 2_000));
      resolve(code);
    });
  });

  async function finish(): Promise<RunOutcome> {
    const code = await exited;
    await linesRead;
    timers.forEach(clearTimeout);

    const result = parser.result;
    const usage = result ? { ...result.usage } : null;
    const session = parser.sessionId ?? resume;
    if (usage && result?.totalCostUsd !== null && result) {
      const total = result.totalCostUsd!;
      usage.cost_usd = Math.max(0, Math.round((total - (previousCost ?? 0)) * 1e8) / 1e8);
      const file = session && total > 0 ? costFile(env, session) : null;
      if (file) {
        try {
          await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
          await writeFile(file, String(total));
        } catch {
          events.push(systemLog('warn', 'log.session_cost_unsaved'));
        }
      }
      if (resume && previousCost === null && total > 0) {
        events.push(systemLog('warn', 'log.session_cost_unknown'));
      }
      events.push({ type: 'usage', payload: usage });
    }
    if (parser.apiKeySource && parser.apiKeySource !== 'none') {
      events.push(systemLog('info', 'log.api_key_billing', { source: parser.apiKeySource }));
    }

    const base = { usage, session_ref: parser.sessionId ?? resume, result: null };
    if (cancelled) return { ...base, status: 'cancelled', exit_reason: 'cancelled' };
    if (result && !result.isError) {
      return {
        ...base,
        status: 'succeeded',
        exit_reason: null,
        result: { summary: result.text ?? '' },
      };
    }
    events.push(
      result
        ? {
            type: 'log',
            payload: {
              level: 'error',
              message: result.text || result.errors.join('; ') || result.subtype,
            },
          }
        : systemLog('error', 'log.claude_no_result', {
            code: String(code ?? 'Signal'),
            stderr: stderr.trim(),
          }),
    );
    if (parser.limit) {
      const { resetsAt } = parser.limit;
      return {
        ...base,
        status: 'failed',
        exit_reason: 'usage_limit',
        ...(resetsAt ? { retry_at: resetsAt } : {}),
      };
    }
    return { ...base, status: 'failed', exit_reason: result ? failureReason(result) : 'no_result' };
  }

  const done = finish().finally(() => events.end());
  done.catch(() => {});

  return {
    events,
    // `claude -p` takes no input while it runs; answers arrive as a new run with `--resume`.
    async sendInput() {
      events.push(systemLog('warn', 'log.headless_no_input'));
    },
    async cancel() {
      if (cancelled || child.exitCode !== null || child.signalCode !== null) return;
      cancelled = true;
      // SIGINT still yields a `result` line with the costs, SIGTERM does not (S-4).
      signal(child, 'SIGINT', false);
      timers.push(
        setTimeout(() => signal(child, 'SIGTERM', true), grace),
        setTimeout(() => signal(child, 'SIGKILL', true), 2 * grace),
      );
    },
    wait: () => done,
  };
}

function warn(message: string): RunEventData {
  return { type: 'log', payload: { level: 'warn', message } };
}
