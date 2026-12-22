/**
 * The proxy between an agent and the plugin servers (PLAN 9.3): filters tool lists, checks the
 * `effect`, asks for approvals and logs every call. The agent never talks to a plugin directly.
 */
import type { Client } from '@modelcontextprotocol/client';
import { Server, type CallToolResult, type Tool } from '@modelcontextprotocol/server';
import { createRedactor, type Redactor } from '@werkbank/shared';
import {
  EXECUTE_TOOL,
  PENDING_MARKER,
  type ApprovalAnswer,
  type ApprovalRequester,
} from './approvals.ts';
import { fileCallLog, type CallLog, type CallRecord } from './call-log.ts';
import type { GatewayConfig, Upstream } from './config.ts';
import { describeTool, exposedName, needsApproval, type ToolInfo } from './policy.ts';
import { callHash } from './hash.ts';
import { hardLock } from './locks.ts';
import { connectUpstream } from './upstream.ts';

export interface GatewayOptions {
  config: GatewayConfig;
  approvals?: ApprovalRequester | null;
  log?: CallLog;
  /** Reserve before the upstream write. Only a positive reply confirms it. */
  reserveExternal?: (tool: string, fingerprint: string) => () => void;
  /** Recheck a tool's current connection and plugin grant before forwarding. */
  toolStillGranted?: (tool: string) => boolean;
  toolGrantBinding?: (tool: string) => string | undefined;
  /** Removes what the server knows to be secret from the results the agent gets. */
  redact?: (text: string) => string;
  /** Diagnostics; secrets are already removed. */
  warn?: (message: string) => void;
}

interface Entry {
  info: ToolInfo;
  plugin: Upstream;
  client: Client;
  /** Name the plugin's server knows. */
  name: string;
  tool: Tool;
}

export interface Gateway {
  /** A new MCP server over the same tools; `serveStdio` asks for one per connection. */
  server(): Server;
  close(): Promise<void>;
}

/** Every value that came from the server side and could be a secret. */
function redactorFor(config: GatewayConfig): Redactor {
  const redactor = createRedactor();
  for (const { server } of config.plugins) {
    const values = 'url' in server ? server.headers : server.env;
    for (const value of Object.values(values)) redactor.addSecret(value);
  }
  return redactor;
}

/** Applies `redact` to every string of a JSON-like value. */
function createDeepRedactor(redact: (text: string) => string) {
  const deep = (value: unknown): unknown => {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(deep);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, deep(entry)]));
    }
    return value;
  };
  return deep;
}

const failure = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

export async function createGateway(options: GatewayOptions): Promise<Gateway> {
  const { config, approvals = null } = options;
  const redactor = redactorFor(config);
  const log = options.log ?? fileCallLog(config.log_file, redactor);
  const warn = (message: string) => options.warn?.(redactor.redact(message));
  const released = new Set(config.tools);
  const entries = new Map<string, Entry>();
  const clients: Client[] = [];

  for (const plugin of config.plugins) {
    try {
      const client = await connectUpstream(plugin, (text) => warn(`[${plugin.id}] ${text}`));
      clients.push(client);
      // Without a cursor the client collects all pages.
      const { tools } = await client.listTools();
      for (const tool of tools) {
        const info = describeTool(plugin.id, plugin.tools, tool.name);
        if (!released.has(info.id)) continue;
        const exposed = exposedName(info.id);
        if (entries.has(exposed)) {
          warn(`Werkzeug ${info.id} ausgelassen: der Name ${exposed} ist schon vergeben.`);
          continue;
        }
        entries.set(exposed, { info, plugin, client, name: tool.name, tool });
      }
    } catch (error) {
      // One broken plugin must not take the others away from the run.
      warn(`Plugin ${plugin.id} startet nicht: ${(error as Error).message}`);
    }
  }

  const recorder =
    (entry: Entry | undefined, exposed: string, started: number, input: unknown) =>
    (
      decision: CallRecord['decision'],
      status: CallRecord['status'],
      note: string | null = null,
      sent: unknown = input,
    ) =>
      log({
        at: new Date(started).toISOString(),
        run_id: config.run_id,
        tool: entry?.info.id ?? exposed,
        effect: entry?.info.effect ?? null,
        decision,
        status,
        duration_ms: Date.now() - started,
        input: redactor.redactDeep(sent),
        note,
      });
  type Recorder = ReturnType<typeof recorder>;

  async function call(
    exposed: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    const started = Date.now();
    const entry = entries.get(exposed);
    const record = recorder(entry, exposed, started, input);

    if (!entry) {
      record('hidden', null);
      return failure(`Das Werkzeug ${exposed} steht in diesem Lauf nicht zur Verfügung.`);
    }

    const locked = hardLock(entry.info.id, entry.info.effect, input);
    if (locked) {
      record('denied', null, locked);
      return failure(`Nicht ausgeführt: ${locked}`);
    }

    let args = input;
    let decision: CallRecord['decision'] = 'allowed';
    if (needsApproval(config.approval_level, entry.info)) {
      const binding = options.toolGrantBinding?.(entry.info.id);
      let answer: ApprovalAnswer | null = null;
      let reason = 'Es gibt noch keinen Freigabedienst.';
      if (approvals) {
        try {
          answer = await approvals.request(
            {
              run_id: config.run_id,
              card_id: config.card_id,
              plugin_id: entry.plugin.id,
              tool: entry.info.id,
              effect: entry.info.effect,
              preview: entry.info.approvalPreview,
              input,
              ...(binding ? { binding } : {}),
            },
            signal,
          );
          reason = answer.note ?? (answer.decision === 'expired' ? 'Abgelaufen.' : 'Abgelehnt.');
        } catch (error) {
          reason = `Freigabe nicht möglich: ${(error as Error).message}`;
        }
      }
      if (answer?.decision === 'pending') {
        record('denied', null, 'Wartet auf Freigabe.');
        return failure(
          `${PENDING_MARKER}: ${entry.info.id} wartet auf die Freigabe des Menschen ` +
            `(${answer.approval_id}). Noch nicht ausgeführt. Beende jetzt deinen Zug ohne weitere ` +
            'Arbeit; nach der Entscheidung wirst du erneut gestartet.',
        );
      }
      if (answer?.decision !== 'approved' || signal.aborted) {
        record('denied', null, redactor.redact(reason));
        return failure(`Nicht ausgeführt: ${entry.info.id} braucht eine Freigabe. ${reason}`);
      }
      args = answer.input ?? input;
      if (answer.hash !== callHash(entry.plugin.id, entry.info.id, args, binding)) {
        record('denied', null, 'Freigabe passt nicht zum Aufruf.');
        return failure(`Nicht ausgeführt: Die Freigabe passt nicht zu diesem Aufruf.`);
      }
      decision = 'approved';
    }
    return forward(entry, args, decision, record, signal);
  }

  /** A plugin or the service behind it may echo a credential (error messages, stored data). */
  function clean(result: CallToolResult): CallToolResult {
    const hide = options.redact;
    if (!hide) return result;
    const deep = createDeepRedactor(hide);
    return {
      ...result,
      content: result.content.map((block) =>
        block.type === 'text' ? { ...block, text: hide(block.text) } : block,
      ),
      ...(result.structuredContent
        ? { structuredContent: deep(result.structuredContent) as Record<string, unknown> }
        : {}),
    };
  }

  async function forward(
    entry: Entry,
    args: Record<string, unknown>,
    decision: CallRecord['decision'],
    record: Recorder,
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    try {
      if (options.toolStillGranted?.(entry.info.id) === false) {
        record('denied', null, 'Google-Zugriff geändert. / Google access changed.');
        return failure('Google-Zugriff geändert. / Google access changed.');
      }
      const confirm =
        entry.info.effect === 'external'
          ? options.reserveExternal?.(entry.info.id, callHash(entry.plugin.id, entry.info.id, args))
          : undefined;
      const result = await entry.client.callTool({ name: entry.name, arguments: args }, { signal });
      if (!result.isError) confirm?.();
      record(decision, result.isError ? 'error' : 'ok', null, args);
      return clean(result);
    } catch (error) {
      const message = redactor.redact((error as Error).message);
      record(decision, 'error', message, args);
      return failure(`Fehler in ${entry.info.id}: ${message}`);
    }
  }

  /** Runs the approved call exactly as the human saw it; the agent only names the approval. */
  async function execute(approvalId: string, signal: AbortSignal): Promise<CallToolResult> {
    const started = Date.now();
    let approved;
    try {
      approved = await approvals!.take!(approvalId, signal);
    } catch (error) {
      return failure(`Freigabe nicht möglich: ${redactor.redact((error as Error).message)}`);
    }
    const { decision, tool = '', plugin_id = '', input = {}, hash } = approved;
    const entry = entries.get(exposedName(tool));
    if (decision !== 'approved') {
      return failure(`Nicht ausgeführt: ${approved.note ?? 'Keine gültige Freigabe.'}`);
    }
    if (!entry || entry.info.id !== tool || entry.plugin.id !== plugin_id) {
      return failure(`Nicht ausgeführt: ${tool} steht in diesem Lauf nicht zur Verfügung.`);
    }
    const record = recorder(entry, tool, started, input);
    const locked = hardLock(tool, entry.info.effect, input);
    if (
      locked ||
      hash !== callHash(plugin_id, tool, input, options.toolGrantBinding?.(tool)) ||
      signal.aborted
    ) {
      record('denied', null, locked ?? 'Freigabe passt nicht zum Aufruf.');
      return failure(`Nicht ausgeführt: ${locked ?? 'Die Freigabe passt nicht zum Aufruf.'}`);
    }
    return forward(entry, input, 'approved', record, signal);
  }

  return {
    server() {
      const server = new Server(
        { name: 'werkbank-plugins', version: '0.1.0' },
        { capabilities: { tools: {} } },
      );
      const executeTool: Tool = {
        name: EXECUTE_TOOL,
        description:
          'Einen vom Menschen freigegebenen Aufruf ausführen, genau so wie er angezeigt wurde.',
        inputSchema: {
          type: 'object',
          properties: { approval_id: { type: 'string' } },
          required: ['approval_id'],
        },
      };
      const canExecute = entries.size > 0 && approvals?.take !== undefined;
      server.setRequestHandler('tools/list', () => ({
        tools: [
          ...[...entries].map(([name, { tool }]) => ({ ...tool, name })),
          ...(canExecute ? [executeTool] : []),
        ],
      }));
      server.setRequestHandler('tools/call', (request, ctx) => {
        const { name, arguments: input = {} } = request.params;
        return name === EXECUTE_TOOL && canExecute
          ? execute(String(input.approval_id ?? ''), ctx.mcpReq.signal)
          : call(name, input, ctx.mcpReq.signal);
      });
      return server;
    },
    async close() {
      await Promise.all(clients.map((client) => client.close().catch(() => {})));
    },
  };
}
