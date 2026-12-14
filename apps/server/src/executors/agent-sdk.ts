/**
 * Executor `agent-sdk` (PLAN 6.4, 6.6): the Claude Agent SDK for runs without a repository. The
 * agent has no file or shell tools, only the MCP servers of the run and, for research, the web.
 *
 * Only with an API key (D-08, spike S-2): the SDK starts Claude Code, which would otherwise take
 * any login it finds. It therefore gets its own configuration folder and no other credentials.
 *
 * Options checked against `sdk.d.ts` of `@anthropic-ai/claude-agent-sdk` 0.3.341 and
 * https://code.claude.com/docs/en/agent-sdk/typescript. MCP servers go over stdin by default, so
 * their tokens do not appear in the process list.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { AsyncQueue } from '@werkbank/runner-core/async-queue';
import type { Executor, RunContext, RunHandle, RunOutcome } from '@werkbank/runner-core';
import { claudeEnv, costFile, DENIED, readCost } from '@werkbank/runner-core/executors/claude-code';
import {
  ClaudeStreamParser,
  failureReason,
} from '@werkbank/runner-core/executors/claude-code-stream';
import type { RunEventData } from '@werkbank/shared';

export type AgentQuery = (params: {
  prompt: string;
  options: Options;
}) => AsyncIterable<SDKMessage>;

export interface AgentSdkOptions {
  dataDir: string;
  /** Tests use a stand-in; by default the SDK is loaded on the first run. */
  query?: AgentQuery;
}

const SYSTEM_PROMPT =
  'Du bist der Agent der Werkbank und erledigst die Aufgabe einer Karte. Du arbeitest nur mit den bereitgestellten Werkzeugen und antwortest auf Deutsch.';

/** Everything that would authenticate differently than with the API key. */
const OTHER_CREDENTIALS = /^(ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_.*)$/;

export function agentSdkEnv(env: Record<string, string>, home: string): Record<string, string> {
  const clean = Object.fromEntries(
    Object.entries(claudeEnv(env)).filter(([key]) => !OTHER_CREDENTIALS.test(key)),
  );
  return { ...clean, CLAUDE_CONFIG_DIR: home };
}

async function sdkQuery(): Promise<AgentQuery> {
  return (await import('@anthropic-ai/claude-agent-sdk')).query;
}

async function mcpServers(path: string | null): Promise<NonNullable<Options['mcpServers']>> {
  if (!path) return {};
  const config = JSON.parse(await readFile(path, 'utf8')) as {
    mcpServers?: Options['mcpServers'];
  };
  return config.mcpServers ?? {};
}

export function createAgentSdkExecutor(settings: AgentSdkOptions): Executor {
  const home = join(settings.dataDir, 'agent-sdk');

  return {
    id: 'agent-sdk',
    restrictsTools: true,

    async detect() {
      // Whether there is a key is only known per run: it comes with the assignment.
      try {
        if (!settings.query) await sdkQuery();
        return { installed: true, version: null, authenticated: null };
      } catch {
        return { installed: false, version: null, authenticated: false };
      }
    },

    models: async () => [
      { id: 'auto', label: 'Automatisch' },
      { id: 'opus', label: 'Opus', tier: 'strong' },
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'haiku', label: 'Haiku', tier: 'small' },
    ],

    async start(ctx) {
      // Without this list the run has a repository, which this executor cannot work in.
      if (!ctx.builtinTools) {
        throw new Error('„agent-sdk“ führt nur Aktionen und Recherchen ohne Repository aus.');
      }
      if (!ctx.env.ANTHROPIC_API_KEY) {
        throw new Error(
          '„agent-sdk“ braucht einen Anthropic-API-Key (Einstellungen > Verbindungen).',
        );
      }
      await mkdir(home, { recursive: true, mode: 0o700 });
      return run(ctx, [...ctx.builtinTools], settings.query ?? (await sdkQuery()), home);
    },
  };
}

async function run(
  ctx: RunContext,
  builtin: string[],
  query: AgentQuery,
  home: string,
): Promise<RunHandle> {
  const env = agentSdkEnv(ctx.env, home);
  const resume = ctx.resumeSessionRef;
  const previousCost = resume ? await readCost(costFile(env, resume)) : null;
  const servers = await mcpServers(ctx.mcpConfigPath);
  const abort = new AbortController();
  let stderr = '';
  const options: Options = {
    abortController: abort,
    cwd: ctx.workdir,
    env,
    tools: builtin,
    // `dontAsk` denies everything that is not listed here.
    allowedTools: [...builtin, ...Object.keys(servers).map((name) => `mcp__${name}`)],
    disallowedTools: DENIED,
    permissionMode: 'dontAsk',
    settingSources: [],
    mcpServers: servers,
    strictMcpConfig: true,
    systemPrompt: SYSTEM_PROMPT,
    stderr: (data) => (stderr = (stderr + data).slice(-4000)),
    ...(ctx.model && ctx.model !== 'auto' ? { model: ctx.model } : {}),
    ...(ctx.maxCostUsd !== null ? { maxBudgetUsd: ctx.maxCostUsd } : {}),
    ...(resume ? { resume } : {}),
  };

  const events = new AsyncQueue<RunEventData>();
  // The SDK yields the same messages as `claude -p --output-format stream-json`.
  const parser = new ClaudeStreamParser();

  async function finish(): Promise<RunOutcome> {
    let error: string | null = null;
    try {
      for await (const message of query({ prompt: ctx.prompt, options })) {
        for (const event of parser.push(JSON.stringify(message))) events.push(event);
      }
    } catch (cause) {
      // The SDK also throws after an error result, which is then the better explanation.
      error = (cause as Error).message;
    }

    const result = parser.result;
    const usage = result ? { ...result.usage } : null;
    const session = parser.sessionId ?? resume;
    const total = result?.totalCostUsd;
    if (usage && typeof total === 'number') {
      usage.cost_usd = Math.max(0, Math.round((total - (previousCost ?? 0)) * 1e8) / 1e8);
      const file = session && total > 0 ? costFile(env, session) : null;
      if (file) {
        await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
          .then(() => writeFile(file, String(total)))
          .catch(() => events.push(log('warn', 'Kostenstand konnte nicht gespeichert werden.')));
      }
    }
    if (usage) events.push({ type: 'usage', payload: usage });

    const base = { usage, session_ref: session, result: null };
    if (abort.signal.aborted) return { ...base, status: 'cancelled', exit_reason: 'cancelled' };
    if (result && !result.isError) {
      return {
        ...base,
        status: 'succeeded',
        exit_reason: null,
        result: { summary: result.text ?? '' },
      };
    }
    const message = result
      ? result.text || result.errors.join('; ') || result.subtype
      : `Das Agent SDK endete ohne Ergebnis. ${error ?? ''} ${stderr}`.trim();
    events.push(log('error', message));
    return { ...base, status: 'failed', exit_reason: result ? failureReason(result) : 'no_result' };
  }

  const done = finish().finally(() => events.end());
  done.catch(() => {});

  return {
    events,
    // Answers arrive as a new run that resumes the session (D-95).
    async sendInput() {
      events.push(log('warn', 'Eingaben während eines Laufs nimmt „agent-sdk“ nicht an.'));
    },
    async cancel() {
      abort.abort();
    },
    wait: () => done,
  };
}

function log(level: 'warn' | 'error', message: string): RunEventData {
  return { type: 'log', payload: { level, message } };
}
