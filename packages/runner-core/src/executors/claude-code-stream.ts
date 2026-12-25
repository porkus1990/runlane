/**
 * Parser for `claude -p --output-format stream-json --verbose` (spike S-4, recorded with Claude
 * Code 2.1.346, `docs/spikes/fixtures/`). Unknown types, subtypes and fields are ignored.
 */
import { systemLog } from '@runlane/shared';
import type { RunEventData, RunUsage } from '@runlane/shared';

export interface StreamResult {
  /** `is_error`, not `subtype`: API and login errors also arrive as `success` (S-4 rule 1). */
  isError: boolean;
  subtype: string;
  terminalReason: string | null;
  apiErrorStatus: number | null;
  text: string | null;
  errors: string[];
  startupFailure: string | null;
  /** Cumulative over the whole session, also after `--resume` (S-4 rule 6). */
  totalCostUsd: number | null;
  /** Tokens and duration of this call only, without costs. */
  usage: RunUsage;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** `ToolSearch` only loads deferred MCP tools and is noise in the run view (S-4 rule 9). */
const HIDDEN_TOOLS = new Set(['ToolSearch']);

/** Tool results are a string or a list of blocks. */
function outputText(content: unknown): unknown {
  if (!Array.isArray(content)) return content ?? '';
  return content
    .map((block: unknown) => (isObject(block) && str(block.text)) || JSON.stringify(block))
    .join('\n');
}

export class ClaudeStreamParser {
  sessionId: string | null = null;
  result: StreamResult | null = null;
  /** `none` for a subscription login, otherwise where the API key came from. */
  apiKeySource: string | null = null;
  #hidden = new Set<string>();
  #limited = false;
  /** The provider refused further requests (`rate_limit_info.status` `rejected`). */
  limit: { resetsAt: string | null } | null = null;

  /** Events for one output line; lines that are not JSON are ignored. */
  push(line: string): RunEventData[] {
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      return [];
    }
    if (!isObject(data)) return [];
    switch (data.type) {
      case 'system':
        return this.#system(data);
      case 'assistant':
        return this.#assistant(data);
      case 'user':
        return this.#user(data);
      case 'rate_limit_event':
        return this.#rateLimit(data);
      case 'result':
        this.#result(data);
        return [];
      default:
        return [];
    }
  }

  #system(data: Json): RunEventData[] {
    if (data.subtype === 'init') {
      this.sessionId = str(data.session_id);
      this.apiKeySource = str(data.apiKeySource);
      const events: RunEventData[] = [
        systemLog('info', 'log.claude_version', {
          version: str(data.claude_code_version) ?? '?',
          model: str(data.model) ?? '?',
        }),
      ];
      const servers = Array.isArray(data.mcp_servers) ? data.mcp_servers : [];
      for (const server of servers) {
        if (isObject(server) && server.status === 'failed') {
          events.push(systemLog('warn', 'log.mcp_failed', { name: str(server.name) ?? '?' }));
        }
      }
      return events;
    }
    if (data.subtype === 'permission_denied') {
      return [systemLog('warn', 'log.tool_denied', { tool: str(data.tool_name) ?? '?' })];
    }
    return [];
  }

  #blocks(data: Json): Json[] {
    const content = isObject(data.message) ? data.message.content : null;
    return Array.isArray(content) ? content.filter(isObject) : [];
  }

  #assistant(data: Json): RunEventData[] {
    const events: RunEventData[] = [];
    for (const block of this.#blocks(data)) {
      if (block.type === 'text' && str(block.text)) {
        events.push({ type: 'message', payload: { role: 'assistant', text: str(block.text)! } });
      } else if (block.type === 'tool_use') {
        const id = str(block.id) ?? '';
        const tool = str(block.name) ?? '?';
        if (HIDDEN_TOOLS.has(tool)) this.#hidden.add(id);
        else {
          events.push({ type: 'tool_call', payload: { call_id: id, tool, input: block.input } });
        }
      }
    }
    return events;
  }

  #user(data: Json): RunEventData[] {
    const events: RunEventData[] = [];
    for (const block of this.#blocks(data)) {
      if (block.type !== 'tool_result') continue;
      const id = str(block.tool_use_id) ?? '';
      if (this.#hidden.has(id)) continue;
      events.push({
        type: 'tool_result',
        payload: {
          call_id: id,
          output: outputText(block.content),
          is_error: block.is_error === true,
        },
      });
    }
    return events;
  }

  #rateLimit(data: Json): RunEventData[] {
    const info = isObject(data.rate_limit_info) ? data.rate_limit_info : {};
    const limited = str(info.status) !== null && info.status !== 'allowed';
    // Claude Agent SDK 0.3.341, `SDKRateLimitInfo` (sdk.d.ts): `status` is `allowed`,
    // `allowed_warning` or `rejected`; `resetsAt` is a Unix time (seconds).
    if (info.status === 'rejected') this.limit = { resetsAt: resetTime(num(info.resetsAt)) };
    else if (info.status === 'allowed' || info.status === 'allowed_warning') this.limit = null;
    const changed = limited && !this.#limited;
    this.#limited = limited;
    return changed
      ? [
          systemLog('warn', 'log.rate_limit', {
            status: str(info.status)!,
            type: str(info.rateLimitType) ?? '?',
          }),
        ]
      : [];
  }

  #result(data: Json): void {
    const usage = isObject(data.usage) ? data.usage : {};
    const tokens: [Exclude<keyof RunUsage, 'cost_estimated'>, unknown][] = [
      ['input_tokens', usage.input_tokens],
      ['output_tokens', usage.output_tokens],
      ['cache_read_tokens', usage.cache_read_input_tokens],
      ['cache_write_tokens', usage.cache_creation_input_tokens],
      ['turns', data.num_turns],
      ['duration_ms', data.duration_ms],
    ];
    const own: RunUsage = {};
    for (const [key, value] of tokens) {
      const n = num(value);
      if (n !== null) own[key] = Math.round(n);
    }
    this.sessionId ??= data.startup_failure_reason ? null : str(data.session_id);
    this.result = {
      isError: data.is_error !== false,
      subtype: str(data.subtype) ?? '',
      terminalReason: str(data.terminal_reason),
      apiErrorStatus: num(data.api_error_status),
      text: str(data.result),
      errors: Array.isArray(data.errors) ? data.errors.map(String) : [],
      startupFailure: str(data.startup_failure_reason),
      totalCostUsd: num(data.total_cost_usd),
      usage: own,
    };
  }
}

function resetTime(value: number | null): string | null {
  if (value === null || value === 0) return null;
  const date = new Date(value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** `run.exit_reason` of a failed result. */
export function failureReason(result: StreamResult): string {
  if (result.startupFailure === 'resume_target_not_found') return 'resume_failed';
  if (result.subtype === 'error_max_budget_usd') return 'budget_exceeded';
  if (result.subtype === 'error_max_turns') return 'max_turns';
  if (result.apiErrorStatus === 401 || result.apiErrorStatus === 403) return 'auth_failed';
  if (result.terminalReason === 'api_error') return 'api_error';
  return 'execution_error';
}
