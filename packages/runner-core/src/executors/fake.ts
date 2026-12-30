/**
 * Deterministic executor for tests (PLAN 6.4). The script is JSON, taken from (in this order) the
 * constructor, a fenced ```werkbank-fake block in the prompt, or the file in `RUNLANE_FAKE_SCRIPT`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import { PENDING_MARKER } from '@runlane/mcp-gateway/approvals';
import { USD_MICROS, runEventDataSchema, runResultSchema, runUsageSchema } from '@runlane/shared';
import { AsyncQueue } from '../async-queue.ts';
import { readEnv } from '../env-alias.ts';
import type { Executor, RunContext, RunHandle, RunOutcome } from '../executor.ts';

const stepSchema = z.union([
  z.strictObject({ event: runEventDataSchema }),
  z.strictObject({ message: z.string() }),
  // Exercise the real scoped create_card tool with a bounded local fixture.
  z.strictObject({
    part: z.strictObject({ title: z.string().min(1).max(100), required: z.boolean() }),
  }),
  /** Asks a question and waits for `sendInput`; the answer is echoed as a message. */
  z.strictObject({ ask: z.string() }),
  z.strictObject({ sleep_ms: z.number().int().nonnegative() }),
  /** Writes a file inside the work directory. */
  z.strictObject({ write: z.string(), content: z.string() }),
  /** Deletes a file inside the work directory. */
  z.strictObject({ remove: z.string() }),
  /** Reports size and checksum of a file inside the work directory. */
  z.strictObject({ read: z.string() }),
  /** Reports an environment variable of the run (tests only). */
  z.strictObject({ env: z.string() }),
  /** Asks the server for the approval of a plugin call, like the gateway does. */
  z.strictObject({
    approval: z.object({
      plugin_id: z.string(),
      tool: z.string(),
      effect: z.enum(['read', 'internal', 'external']).default('external'),
      preview: z.string().nullable().default(null),
      input: z.record(z.string(), z.unknown()),
    }),
  }),
]);

export const fakeScriptSchema = z.object({
  steps: z.array(stepSchema).default([]),
  outcome: z
    .object({
      status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']).default('succeeded'),
      exit_reason: z.string().nullable().default(null),
      result: runResultSchema.nullable().default({ summary: 'Fertig.' }),
      usage: runUsageSchema.nullable().default(null),
      session_ref: z.string().nullable().default('fake-session'),
    })
    .prefault({}),
});
export type FakeScript = z.input<typeof fakeScriptSchema>;

const FENCE = /```(?:runlane|werkbank)-fake[ \t\r]*\n([\s\S]*?)\n```/;

async function loadScript(ctx: RunContext, fixed?: FakeScript) {
  const fence = FENCE.exec(ctx.prompt)?.[1];
  const file = readEnv(ctx.env, 'FAKE_SCRIPT') ?? readEnv(process.env, 'FAKE_SCRIPT');
  const raw: unknown =
    fixed ?? (fence ? JSON.parse(fence) : file ? JSON.parse(await readFile(file, 'utf8')) : {});
  return fakeScriptSchema.parse(raw);
}

async function askApproval(
  ctx: RunContext,
  call: Record<string, unknown>,
  events: AsyncQueue<z.infer<typeof runEventDataSchema>>,
): Promise<void> {
  const config = JSON.parse(await readFile(ctx.mcpConfigPath!, 'utf8'));
  const { url, headers } = config.mcpServers.werkbank;
  const response = await fetch(`${url}/gateway/request`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(call),
  });
  const answer = (await response.json()) as { decision?: string };
  const tool = `mcp__werkbank-plugins__${String(call.tool).replace('.', '_')}`;
  events.push({ type: 'tool_call', payload: { call_id: 'approval', tool, input: call.input } });
  events.push({
    type: 'tool_result',
    payload: {
      call_id: 'approval',
      output: answer.decision === 'pending' ? PENDING_MARKER : (answer.decision ?? 'error'),
      is_error: answer.decision !== 'approved',
    },
  });
}

export function createFakeExecutor(fixed?: FakeScript): Executor {
  return {
    id: 'fake',
    restrictsTools: true,
    ...(process.env.NODE_ENV === 'test' ? { strictCostFixture: true as const } : {}),
    detect: async () => ({ installed: true, version: '1', authenticated: true }),
    models: async () => [{ id: 'auto', label: 'Automatisch' }],
    async start(ctx: RunContext): Promise<RunHandle> {
      const script = await loadScript(ctx, fixed);
      const events = new AsyncQueue<z.infer<typeof runEventDataSchema>>();
      const abort = new AbortController();
      const inputs: string[] = [];
      let onInput: (() => void) | null = null;

      const cancelled = new Promise<void>((done) =>
        abort.signal.addEventListener('abort', () => done(), { once: true }),
      );
      const say = (text: string) =>
        events.push({ type: 'message', payload: { role: 'assistant', text } });

      async function play(): Promise<RunOutcome> {
        let simulatedCost = 0;
        const budgetEnded = (): RunOutcome => ({
          ...script.outcome,
          status: 'failed',
          exit_reason: 'budget_exceeded',
          result: null,
          usage: { cost_usd: simulatedCost },
        });
        const canSpend = (cost: number) =>
          ctx.strictCostMicros === undefined ||
          Math.round(cost * USD_MICROS) <= ctx.strictCostMicros;
        for (const step of script.steps) {
          if (abort.signal.aborted) break;
          if ('part' in step) {
            if (
              ctx.strictCostMicros !== undefined ||
              process.env.RUNLANE_E2E_FAKE_SYNC !== '1' ||
              !ctx.mcpConfigPath
            )
              throw new Error('Part creation needs a local E2E fixture');
            const config = JSON.parse(await readFile(ctx.mcpConfigPath, 'utf8'));
            const { url, headers } = config.mcpServers.werkbank;
            const target = new URL(url);
            if (
              !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
              target.pathname !== '/api/mcp'
            )
              throw new Error('Part creation only allows the local Runlane server');
            const { connectUpstream } = await import('@runlane/mcp-gateway/upstream');
            const client = await connectUpstream(
              {
                id: 'local-fixture',
                builtin: false,
                dir: null,
                server: { url, headers },
                tools: {},
              },
              () => {},
            );
            try {
              const response = await client.callTool({
                name: 'create_card',
                arguments: {
                  title: step.part.title,
                  kind: 'research',
                  part_of_task: step.part.required,
                  body: 'Lokaler Prüfauftrag.\n\n```runlane-fake\n{"steps":[{"sleep_ms":300}],"outcome":{"result":{"completed":true,"summary":"Nachweis geprüft."}}}\n```',
                },
              });
              if (response.isError) throw new Error('Runlane refused the part');
            } finally {
              await client.close();
            }
          } else if ('approval' in step) {
            if (ctx.strictCostMicros !== undefined)
              throw new Error('A strict fixture cannot call an external tool');
            await askApproval(ctx, step.approval, events);
          } else if ('event' in step) {
            if (step.event.type === 'usage' && step.event.payload.cost_usd !== undefined) {
              if (!canSpend(step.event.payload.cost_usd)) return budgetEnded();
              simulatedCost = Math.max(simulatedCost, step.event.payload.cost_usd);
            }
            events.push(step.event);
          } else if ('message' in step) say(step.message);
          else if ('env' in step) say(`${step.env}=${ctx.env[step.env] ?? ''}`);
          else if ('sleep_ms' in step) {
            let timer: NodeJS.Timeout | undefined;
            const slept = new Promise<void>((done) => (timer = setTimeout(done, step.sleep_ms)));
            await Promise.race([slept, cancelled]);
            clearTimeout(timer);
          } else if ('write' in step || 'remove' in step || 'read' in step) {
            const path = 'write' in step ? step.write : 'read' in step ? step.read : step.remove;
            const target = resolve(ctx.workdir, path);
            const inside = relative(ctx.workdir, target);
            if (inside.startsWith('..') || isAbsolute(inside)) {
              throw new Error('Fake script writes outside the work directory');
            }
            if ('read' in step) {
              const data = await readFile(target);
              const sha256 = createHash('sha256').update(data).digest('hex');
              say(`gelesen ${path}: ${data.length} Bytes, ${sha256}`);
            } else if ('write' in step) {
              await mkdir(dirname(target), { recursive: true });
              await writeFile(target, step.content);
            } else await rm(target, { force: true });
          } else {
            say(step.ask);
            events.push({ type: 'status', payload: { status: 'needs_input' } });
            if (inputs.length === 0) {
              await Promise.race([new Promise<void>((done) => (onInput = done)), cancelled]);
            }
            if (abort.signal.aborted) break;
            events.push({ type: 'status', payload: { status: 'running' } });
            say(`Antwort: ${inputs.shift()}`);
          }
        }
        if (!abort.signal.aborted) {
          if (!canSpend(script.outcome.usage?.cost_usd ?? 0)) return budgetEnded();
          return script.outcome;
        }
        return { ...script.outcome, status: 'cancelled', exit_reason: 'cancelled', result: null };
      }

      const done = play().finally(() => events.end());
      done.catch(() => {});
      return {
        events,
        async sendInput(text) {
          inputs.push(text);
          onInput?.();
        },
        async cancel() {
          abort.abort();
        },
        wait: () => done,
      };
    },
  };
}
