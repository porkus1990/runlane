/**
 * `claude-code` visible in herdr or tmux (PLAN 6.3, AP 5.1): the same CLI, interactive, with the
 * same locks as headless. Events come from Claude Code hooks (`--settings`), never from the screen;
 * the screen is only read to recognise the trust dialog, which is left to the user.
 *
 * Checked with Claude Code 2.1.346, herdr 0.9.5 and tmux 3.2a. Differences to headless:
 * - a turn ends with `Stop`; the run then ends and the window is closed, so nothing keeps working in
 *   the worktree. After `mcp__werkbank__ask_user` the run waits for input instead.
 * - no costs (no hook carries them and `--max-budget-usd` needs `-p`), only tokens from the
 *   transcript. The time limit of the run applies as usual.
 * - `claude` asks for trust in folders it does not know (keyed on the repository, see the docs on
 *   permissions). The run then waits; nothing is typed and `~/.claude.json` is not written.
 */
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunEventData, RunUsage } from '@werkbank/shared';
import { AsyncQueue } from '../async-queue.ts';
import type { RunContext, RunHandle, RunOutcome } from '../executor.ts';
import { safeInput, TERMINAL_KEYS, type TerminalControl } from '../terminal/control.ts';
import type { TerminalHost, TerminalWindow } from '../terminal/hosts.ts';
import { blockedCommand } from './claude-code-guard.ts';
import type { LaunchSpec } from './claude-code-launch.ts';

const SELF = fileURLToPath(import.meta.url);
/** In the single-file build the bundle itself is launcher and hook (apps/runner/src/bin.ts). */
const script = (file: string, command: string) =>
  SELF.endsWith('claude-code-terminal.ts')
    ? [fileURLToPath(new URL(file, import.meta.url))]
    : [SELF, command];
const LAUNCH = script('./claude-code-launch.ts', 'terminal-launch');
const REPORT = script('./claude-code-report.ts', 'terminal-report');

/**
 * Start of the `log` event that says where a run is visible; followed by
 * `<location>. Öffnen: <command>`. The run view (AP 2.6) looks for it.
 */
export const TERMINAL_LOG_PREFIX = 'Im Terminal sichtbar: ';
/** A question of the agent through this tool (AP 2.4) keeps the run open for the answer. */
export const ASK_USER_TOOL = 'mcp__werkbank__ask_user';
const TRUST_DIALOG = /trust\s+this\s+folder|one\s+you\s+trust/i;

const REPORTED_HOOKS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'StopFailure',
  'Interrupt',
];

/** `hooks` for `--settings`; `guard` is the push lock of headless runs. */
export function terminalHooks(guard: object, eventsFile: string): Record<string, object[]> {
  const report = {
    type: 'command',
    command: [process.execPath, ...REPORT, eventsFile]
      .map((part) => JSON.stringify(part))
      .join(' '),
  };
  const hooks: Record<string, object[]> = {};
  for (const name of REPORTED_HOOKS) hooks[name] = [{ hooks: [report] }];
  hooks.PreToolUse!.unshift({ matcher: 'Bash', hooks: [guard] });
  return hooks;
}

export interface TerminalTimings {
  pollMs: number;
  /** Without a session after this time, the screen is checked for the trust dialog. */
  trustCheckMs: number;
  /** Without a session and without that dialog, the start failed. */
  startTimeoutMs: number;
  /** Wait for a background task to wake the agent again after `Stop`. */
  backgroundMs: number;
  stopGraceMs: number;
}

export const TIMINGS: TerminalTimings = {
  pollMs: 250,
  trustCheckMs: 5_000,
  startTimeoutMs: 60_000,
  backgroundMs: 5 * 60_000,
  stopGraceMs: 10_000,
};

interface HookEvent {
  hook_event_name?: string;
  [key: string]: unknown;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const log = (level: 'info' | 'warn' | 'error', message: string): RunEventData => ({
  type: 'log',
  payload: { level, message },
});

/** Tokens of the assistant messages written since `since`, one entry per message id. */
export async function transcriptUsage(path: string, since: number): Promise<RunUsage> {
  const messages = new Map<string, Record<string, unknown>>();
  const text = await readFile(path, 'utf8').catch(() => '');
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line) as {
        type?: string;
        timestamp?: string;
        message?: { id?: string; usage?: Record<string, unknown> };
      };
      const { id, usage } = entry.message ?? {};
      if (entry.type !== 'assistant' || !id || !usage) continue;
      if (Date.parse(entry.timestamp ?? '') >= since) messages.set(id, usage);
    } catch {
      // not a JSON line
    }
  }
  const total: RunUsage = {};
  const fields = [
    ['input_tokens', 'input_tokens'],
    ['output_tokens', 'output_tokens'],
    ['cache_read_tokens', 'cache_read_input_tokens'],
    ['cache_write_tokens', 'cache_creation_input_tokens'],
  ] as const;
  for (const usage of messages.values()) {
    for (const [own, theirs] of fields) {
      const n = usage[theirs];
      if (typeof n === 'number') total[own] = (total[own] ?? 0) + n;
    }
  }
  return total;
}

/** Reads the complete lines added to a file since the last call. */
function follow(path: string): () => Promise<HookEvent[]> {
  let offset = 0;
  let rest = Buffer.alloc(0);
  return async () => {
    const file = await open(path, 'r').catch(() => null);
    if (!file) return [];
    try {
      const { size } = await file.stat();
      if (size <= offset) return [];
      const chunk = Buffer.alloc(size - offset);
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
      offset += bytesRead;
      rest = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
    } finally {
      await file.close();
    }
    const end = rest.lastIndexOf('\n');
    if (end < 0) return [];
    const lines = rest.subarray(0, end).toString('utf8').split('\n');
    rest = rest.subarray(end + 1);
    return lines.flatMap((line) => {
      try {
        return [JSON.parse(line) as HookEvent];
      } catch {
        return [];
      }
    });
  };
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Windows still open when the runner process ends are closed. */
const openWindows = new Set<TerminalWindow>();
let exitHook = false;

export interface TerminalRun {
  host: TerminalHost;
  command: string;
  /** Arguments of the CLI; gets the event file for the hooks. */
  args: (eventsFile: string) => string[];
  env: Record<string, string>;
  timings?: Partial<TerminalTimings>;
}

export async function startInTerminal(ctx: RunContext, run: TerminalRun): Promise<RunHandle> {
  const timings = { ...TIMINGS, ...run.timings };
  const started = Date.now();
  // Outside the worktree; mode 0700.
  const dir = await mkdtemp(join(tmpdir(), 'werkbank-term-'));
  const eventsFile = join(dir, 'events.jsonl');
  let window: TerminalWindow;
  try {
    const specFile = join(dir, 'launch.json');
    const spec: LaunchSpec = {
      command: run.command,
      args: run.args(eventsFile),
      env: run.env,
      eventsFile,
      runnerPid: process.pid,
    };
    await writeFile(specFile, JSON.stringify(spec), { mode: 0o600 });
    window = await run.host.open({
      cwd: ctx.workdir,
      label: ctx.label ?? ctx.runId,
      id: ctx.runId,
      argv: [process.execPath, ...LAUNCH, specFile],
    });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  openWindows.add(window);
  if (!exitHook) {
    exitHook = true;
    process.on('exit', () => openWindows.forEach((w) => w.closeSync()));
  }

  const events = new AsyncQueue<RunEventData>();
  events.push(
    log(
      'info',
      `${TERMINAL_LOG_PREFIX}${window.location}.` +
        (window.openCommand ? ` Öffnen: ${window.openCommand}` : ''),
    ),
  );
  if (ctx.maxCostUsd !== null) {
    events.push(
      log('warn', 'Sichtbare Ausführung misst keine Kosten; das Kostenlimit greift nicht.'),
    );
  }

  const read = follow(eventsFile);
  let cancelled = false;
  let session: string | null = null;
  let transcript: string | null = null;
  let launcherPid: number | null = null;
  let exited = false;
  let waiting: 'trust' | 'input' | null = null;
  let asked = false;
  let prompts = 0;
  let lastText = '';
  let backgroundUntil: number | null = null;
  let end: { status: RunOutcome['status']; reason: string | null } | null = null;
  /** Taken over in the web terminal: the end of a turn does not end the run. */
  let held = false;
  /** The turn is over and only the takeover keeps the run open. */
  let parked = false;
  ctx.terminal?.state(false);

  const status = (next: 'needs_input' | 'running', reason?: string) =>
    events.push({ type: 'status', payload: { status: next, ...(reason ? { reason } : {}) } });
  const resume = () => {
    if (waiting) status('running');
    waiting = null;
  };
  const fail = (reason: string, message: string) => {
    if (end) return;
    events.push(log('error', message));
    end = { status: 'failed', reason };
  };
  const succeed = () => (end ??= { status: 'succeeded', reason: null });

  function handle(event: HookEvent): void {
    switch (event.hook_event_name) {
      case 'Launch':
        launcherPid = typeof event.pid === 'number' ? event.pid : null;
        return;
      case 'SessionStart':
        session = str(event.session_id);
        transcript = str(event.transcript_path);
        events.push(log('info', `Claude Code interaktiv, Modell ${str(event.model) ?? '?'}`));
        resume();
        return;
      case 'UserPromptSubmit':
        // The first one is the prompt of the run; later ones were typed or sent as input.
        if (prompts++ > 0) {
          events.push({
            type: 'message',
            payload: { role: 'user', text: str(event.prompt) ?? '' },
          });
        }
        backgroundUntil = null;
        parked = false;
        resume();
        return;
      case 'PreToolUse': {
        const tool = str(event.tool_name) ?? '?';
        // Loads deferred MCP tools, noise in the run view (as headless).
        if (tool === 'ToolSearch') return;
        if (tool === ASK_USER_TOOL) asked = true;
        const call_id = str(event.tool_use_id) ?? '';
        events.push({ type: 'tool_call', payload: { call_id, tool, input: event.tool_input } });
        const command = (event.tool_input as { command?: unknown } | undefined)?.command;
        const reason = tool === 'Bash' && str(command) ? blockedCommand(str(command)!) : null;
        if (reason) {
          events.push({
            type: 'tool_result',
            payload: { call_id, output: reason, is_error: true },
          });
        }
        return;
      }
      case 'PostToolUse':
      case 'PostToolUseFailure': {
        if (event.tool_name === 'ToolSearch') return;
        const failed = event.hook_event_name === 'PostToolUseFailure';
        events.push({
          type: 'tool_result',
          payload: {
            call_id: str(event.tool_use_id) ?? '',
            output: (failed ? event.error : event.tool_response) ?? '',
            is_error: failed,
          },
        });
        return;
      }
      case 'PermissionRequest':
        events.push(log('warn', `Werkzeug ${str(event.tool_name) ?? '?'} wurde abgelehnt.`));
        return;
      case 'Stop': {
        lastText = str(event.last_assistant_message) ?? lastText;
        if (lastText) {
          events.push({ type: 'message', payload: { role: 'assistant', text: lastText } });
        }
        if (asked) {
          asked = false;
          waiting = 'input';
          status('needs_input', 'Rückfrage des Agents');
        } else if (held) {
          parked = true;
          waiting = 'input';
          status('needs_input', 'Übernommen: wartet auf deine Eingabe');
        } else if (Array.isArray(event.background_tasks) && event.background_tasks.length > 0) {
          backgroundUntil = Date.now() + timings.backgroundMs;
        } else succeed();
        return;
      }
      case 'StopFailure': {
        const error = str(event.error) ?? 'unknown';
        fail(
          error === 'authentication_failed' ? 'auth_failed' : 'api_error',
          str(event.last_assistant_message) ?? `API-Fehler: ${error}`,
        );
        return;
      }
      case 'Interrupt':
        if (held) parked = true;
        if (waiting) return;
        waiting = 'input';
        status('needs_input', 'Im Terminal unterbrochen');
        return;
      case 'Exit':
        exited = true;
        if (event.hangup === true) {
          fail('terminal_closed', 'Das Terminal-Fenster wurde geschlossen.');
        } else if (session) {
          fail('no_result', `Claude Code wurde beendet (Code ${String(event.code ?? 'Signal')}).`);
        } else if (waiting === 'trust') {
          fail('not_trusted', 'Dem Ordner wurde im Terminal nicht vertraut.');
        } else {
          fail(
            'terminal_start_failed',
            `Claude Code startet im Terminal nicht${event.error ? `: ${String(event.error)}` : '.'}`,
          );
        }
    }
  }

  const sleep = () => new Promise((done) => setTimeout(done, timings.pollMs));
  const drain = async () => (await read()).forEach(handle);

  async function watch(): Promise<void> {
    let checked = Date.now();
    while (!end && !cancelled) {
      await drain();
      if (end || cancelled) break;
      const now = Date.now();
      if (backgroundUntil && now > backgroundUntil) succeed();
      if (!session && waiting !== 'trust' && now - started > timings.trustCheckMs) {
        const screen = await window.screen();
        if (TRUST_DIALOG.test(screen)) {
          waiting = 'trust';
          events.push(
            log(
              'warn',
              'Claude Code fragt, ob diesem Ordner vertraut wird. Bitte im Terminal „Yes“ wählen ' +
                '(vorausgewählt ist „No“).',
            ),
          );
          status('needs_input', 'Vertrauens-Dialog im Terminal');
        } else if (now - started > timings.startTimeoutMs) {
          fail('terminal_start_failed', `Keine Sitzung gestartet.\n${screen.trim().slice(-2000)}`);
        }
      }
      if (now - checked > 2_000) {
        checked = now;
        if (!(await window.alive())) {
          await drain();
          fail('terminal_closed', 'Das Terminal-Fenster wurde geschlossen.');
        }
      }
      await sleep();
    }
  }

  /** Ends Claude Code and the window; background work of the agent must not outlive the run. */
  async function shutDown(): Promise<void> {
    await drain();
    if (launcherPid && !exited) {
      try {
        process.kill(launcherPid, 'SIGTERM');
      } catch {
        // already gone
      }
      const deadline = Date.now() + timings.stopGraceMs;
      // A killed launcher reports nothing, so also watch the process itself.
      while (!exited && running(launcherPid) && Date.now() < deadline) {
        await sleep();
        await drain();
      }
    }
    await window.close();
    openWindows.delete(window);
  }

  async function finish(): Promise<RunOutcome> {
    try {
      await watch();
      // Events after the end belong to the shutdown and are not reported.
      const result = cancelled ? null : end;
      end ??= { status: 'cancelled', reason: 'cancelled' };
      await shutDown();
      let usage: RunUsage | null = null;
      if (transcript) {
        usage = {
          ...(await transcriptUsage(transcript, started)),
          // The clock of WSL can jump backwards.
          duration_ms: Math.max(0, Date.now() - started),
        };
        events.push({ type: 'usage', payload: usage });
      }
      const base = { usage, session_ref: session ?? ctx.resumeSessionRef, result: null };
      if (!result) return { ...base, status: 'cancelled', exit_reason: 'cancelled' };
      return {
        ...base,
        status: result.status,
        exit_reason: result.reason,
        result: result.status === 'succeeded' ? { summary: lastText } : null,
      };
    } finally {
      await window.close();
      openWindows.delete(window);
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function sendInput(text: string): Promise<void> {
    // Enter in the trust dialog would choose "No".
    if (!session) {
      events.push(log('warn', 'Eingabe nicht gesendet: bitte zuerst im Terminal bestätigen.'));
      return;
    }
    const safe = safeInput(text);
    if (end || cancelled || !safe) return;
    try {
      await window.send(safe);
    } catch (error) {
      events.push(log('warn', `Eingabe nicht gesendet: ${(error as Error).message}`));
    }
  }

  function control(action: TerminalControl): void {
    if (end || cancelled) return;
    if (action.type === 'resize') return window.resize?.(action.cols, action.rows);
    if (action.type === 'takeover' || action.type === 'release') {
      const next = action.type === 'takeover';
      if (next === held) return;
      held = next;
      ctx.terminal?.state(held);
      events.push(log('info', held ? 'Lauf übernommen.' : 'Lauf zurückgegeben.'));
      if (!held && parked) {
        resume();
        succeed();
      }
      return;
    }
    if (!held) return;
    if (action.type === 'text') void sendInput(action.text);
    else window.write?.(TERMINAL_KEYS[action.key]);
  }

  const done = finish().finally(() => events.end());
  done.catch(() => {});

  return {
    events,
    sendInput,
    terminal: control,
    async cancel() {
      if (!end) cancelled = true;
    },
    wait: () => done,
  };
}
