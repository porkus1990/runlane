/** The generic executor for CLI templates (PLAN 6.4). Headless only: one prompt, one process. */
import {
  renderSystemText,
  SystemError,
  systemLog,
  type SystemCode,
  type SystemParam,
} from '@runlane/shared';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { RunEventData } from '@runlane/shared';
import { AsyncQueue } from '../async-queue.ts';
import { readEnv } from '../env-alias.ts';
import { agentEnv } from '../env.ts';
import type { Executor, ModelInfo, RunContext, RunHandle, RunOutcome } from '../executor.ts';
import { exec } from '../process.ts';
import { applyAgentLimits } from '../resources.ts';
import { setupMcp, type McpSetup } from './template-mcp.ts';
import { matches, OutputParser, pick, stripAnsi } from './template-parser.ts';
import type { CliTemplate } from './template.ts';

export interface TemplateExecutorOptions {
  /** Where `opt_in` variables are looked up; default: the runner's environment. */
  optIns?: Record<string, string | undefined>;
  /** Time between SIGINT, SIGTERM and SIGKILL after a cancel. */
  killGraceMs?: number;
  /** Environment for detection and model list; defaults to the runner's without its secrets. */
  env?: Record<string, string>;
}

const DETECT_TIMEOUT_MS = 20_000;
const MAX_LINE = 4 * 1024 * 1024;
const STDERR_TAIL = 4000;
const AUTO: ModelInfo = { id: 'auto', label: 'Automatisch' };

/** Like `exec`, but keeps the whole output (model catalogues are large). */
function capture(command: string, args: string[], env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: DETECT_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      if (out.length < 8 * MAX_LINE) out += d;
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`Code ${code}`))));
  });
}

export function parseModels(list: CliTemplate['models'], output: string): ModelInfo[] {
  if (list.json) {
    const { json } = list;
    const items = pick(JSON.parse(output), json.list);
    if (!Array.isArray(items)) return [];
    return items.flatMap((item) => {
      const id = pick(item, json.id);
      if (typeof id !== 'string' || (json.where && !matches(item, json.where))) return [];
      const label = json.label ? pick(item, json.label) : null;
      return [{ id, label: typeof label === 'string' ? label : id }];
    });
  }
  const pattern = new RegExp(list.pattern ?? '^(\\S+)$');
  return stripAnsi(output)
    .split('\n')
    .flatMap((line) => {
      const id = pattern.exec(line.trim())?.[1];
      return id ? [{ id, label: id }] : [];
    });
}

async function gitDirs(workdir: string, env: Record<string, string>) {
  const result = await exec(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
    { cwd: workdir, env, timeoutMs: DETECT_TIMEOUT_MS },
  ).catch(() => null);
  const [dir = '', common = ''] = result?.code === 0 ? result.stdout.trim().split('\n') : [];
  return { git_dir: dir, git_common_dir: common };
}

export function buildArgs(
  template: CliTemplate,
  values: Record<string, string>,
  lists: { model_args: string[]; resume_args: string[]; mcp_args: string[] },
): string[] {
  const fill = (text: string) =>
    text.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => values[key] ?? whole);
  const empty = (text: string) =>
    [...text.matchAll(/\{\{(\w+)\}\}/g)].some(([, key]) => values[key!] === '');
  return template.args.flatMap((arg) => {
    if (Array.isArray(arg)) return arg.some(empty) ? [] : arg.map(fill);
    if (arg === '{{model_args}}') return values.model ? lists.model_args.map(fill) : [];
    if (arg === '{{resume_args}}') return values.session ? lists.resume_args.map(fill) : [];
    if (arg === '{{mcp_args}}') return lists.mcp_args;
    return [fill(arg)];
  });
}

export function createTemplateExecutor(
  template: CliTemplate,
  options: TemplateExecutorOptions = {},
): Executor {
  const baseEnv = () => ({ ...(options.env ?? agentEnv(process.env)), ...template.env });
  const uses = (name: string) => JSON.stringify(template.args).includes(`{{${name}}}`);

  async function start(ctx: RunContext): Promise<RunHandle> {
    const optIn = template.opt_in?.env;
    // The template may name either spelling; both are read through the alias rule (E-01).
    const optInName = optIn?.replace(/^(RUNLANE|WERKBANK)_/, '');
    if (optIn && readEnv(options.optIns ?? process.env, optInName!) !== '1') {
      throw new SystemError('log.template_not_released', {
        label: template.label,
        variable: `RUNLANE_${optInName}`,
      });
    }
    const model = ctx.model && ctx.model !== 'auto' ? ctx.model : '';
    const session = template.resume_args.length ? (ctx.resumeSessionRef ?? '') : '';
    // Both are inserted as arguments and must not be read as an option.
    for (const value of [model, session]) {
      if (value.startsWith('-')) throw new SystemError('log.template_value', { value });
    }
    const events = new AsyncQueue<RunEventData>();
    const log = (level: 'info' | 'warn', code: SystemCode, params?: Record<string, SystemParam>) =>
      events.push(systemLog(level, code, params));
    let env: Record<string, string> = { ...ctx.env, ...template.env };

    const git =
      uses('git_dir') || uses('git_common_dir')
        ? await gitDirs(ctx.workdir, env)
        : { git_dir: '', git_common_dir: '' };
    // Sandboxed CLIs can only allow folders that exist; bare mirrors start without `logs`.
    if (git.git_common_dir) await mkdir(join(git.git_common_dir, 'logs'), { recursive: true });

    let mcp: McpSetup | null = null;
    if (ctx.mcpConfigPath) {
      if (template.mcp) {
        mcp = await setupMcp(template.mcp, ctx.mcpConfigPath, ctx.workdir, env);
        env = { ...env, ...mcp.env };
      } else {
        log('warn', 'log.template_no_mcp', { label: template.label });
      }
    }
    // HL-4: without a reported cost only the time limit stops this CLI; say so in the run.
    const measuresCost = template.rules.some((rule) => rule.emit === 'usage' && rule.cost_usd);
    if (ctx.maxCostUsd !== null && !measuresCost) {
      log('warn', 'log.template_no_cost', {
        label: template.label,
        minutes: ctx.maxRuntimeMin,
      });
    }
    if (ctx.resumeSessionRef && !session) {
      log('warn', 'log.template_no_resume', { label: template.label });
    }

    const args = buildArgs(
      template,
      { prompt: ctx.prompt, workdir: ctx.workdir, model, session, ...git },
      {
        model_args: template.model_args,
        resume_args: template.resume_args,
        mcp_args: mcp?.args ?? [],
      },
    );
    const parser = new OutputParser(template, session !== '', (event) => events.push(event));
    const posix = process.platform !== 'win32';
    // HL-10: optional resource limits; warnings become run events.
    const launch = applyAgentLimits(template.command, args, (message) =>
      events.push({ type: 'log', payload: { level: 'warn', message } }),
    );
    const child = spawn(launch.command, launch.args, {
      cwd: ctx.workdir,
      env,
      detached: posix,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (child.pid) ctx.onSpawn?.(child.pid);

    const signal = (name: NodeJS.Signals) => {
      try {
        if (posix && child.pid) process.kill(-child.pid, name);
        else child.kill(name);
      } catch {
        // already gone
      }
    };
    const grace = options.killGraceMs ?? 5_000;
    const timers: NodeJS.Timeout[] = [];
    let cancelled = false;

    // A CLI that exits early closes the pipe; that is not an error of the runner.
    child.stdin.on('error', () => {});
    child.stdin.end(template.prompt === 'stdin' ? ctx.prompt : undefined);

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (buffer + decoder.write(chunk)).split('\n');
      buffer = lines.pop()!;
      if (buffer.length > MAX_LINE) {
        buffer = '';
        log('warn', 'log.template_line_dropped');
      }
      for (const line of lines) parser.line(line);
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-STDERR_TAIL);
    });

    const done = new Promise<RunOutcome>((resolve) => {
      let spawnError: Error | null = null;
      child.on('error', (error) => (spawnError = error));
      // Leftover children (MCP servers, dev servers) would keep the pipes open.
      child.on('exit', () => timers.push(setTimeout(() => signal('SIGKILL'), grace)));
      child.on('close', (code, killedBy) => {
        timers.forEach(clearTimeout);
        signal('SIGKILL');
        parser.line(buffer + decoder.end());
        parser.flush();

        let reason: string | null = null;
        if (spawnError) reason = 'spawn_failed';
        else if (code !== 0) {
          reason = template.exit_reasons[String(code)] ?? `exit_${code ?? killedBy}`;
        } else if (parser.fatalError) reason = 'agent_error';
        else if (template.require_done && !parser.done) reason = 'no_result';
        const status = cancelled ? 'cancelled' : reason ? 'failed' : 'succeeded';
        if (status === 'failed') {
          const detail = spawnError?.message ?? stripAnsi(stderr).trim();
          if (detail) events.push({ type: 'log', payload: { level: 'error', message: detail } });
        }
        const finished = renderSystemText('de', { code: 'result.finished' });
        const summary = parser.lastMessage || (status === 'succeeded' ? finished : '');
        const outcome: RunOutcome = {
          status,
          exit_reason: cancelled ? 'cancelled' : reason,
          result: summary && !cancelled ? { summary } : null,
          usage: parser.usage,
          session_ref: parser.sessionRef ?? (session || null),
        };
        void (mcp?.cleanup() ?? Promise.resolve())
          .catch((error: Error) =>
            log('warn', 'log.template_cleanup_failed', { message: error.message }),
          )
          .finally(() => {
            events.end();
            resolve(outcome);
          });
      });
    });

    return {
      events,
      async sendInput() {
        log('warn', 'log.template_no_input', { label: template.label });
      },
      async cancel() {
        if (cancelled || child.exitCode !== null) return;
        cancelled = true;
        signal('SIGINT');
        timers.push(
          setTimeout(() => signal('SIGTERM'), grace),
          setTimeout(() => signal('SIGKILL'), grace * 2),
        );
      },
      wait: () => done,
    };
  }

  return {
    id: template.id,
    async detect() {
      const env = baseEnv();
      const result = await exec(template.command, template.version_args, {
        env,
        timeoutMs: DETECT_TIMEOUT_MS,
      }).catch(() => null);
      if (result?.code !== 0) return { installed: false, version: null, authenticated: null };
      const output = stripAnsi(`${result.stdout}\n${result.stderr}`);
      let authenticated: boolean | null = null;
      if (template.auth.env.some((name) => env[name])) authenticated = true;
      else if (template.auth.command) {
        const check = await exec(template.command, template.auth.command, {
          env,
          timeoutMs: DETECT_TIMEOUT_MS,
        }).catch(() => null);
        authenticated = check ? check.code === 0 : null;
      }
      return {
        installed: true,
        version: /\d+\.\d+(\.\d+)?[\w.-]*/.exec(output)?.[0] ?? null,
        authenticated,
      };
    },
    async models() {
      const list = template.models;
      let found = list.static ?? [];
      if (list.command) {
        found = await capture(template.command, list.command, baseEnv())
          .then((output) => [...found, ...parseModels(list, output)])
          .catch(() => found);
      }
      return [AUTO, ...found.filter((model) => model.id !== 'auto')];
    },
    start,
  };
}
