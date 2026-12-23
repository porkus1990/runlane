/** The runner's part of the MCP configuration of a run (AP 2.4). */
import { LEGACY_PENDING_MARKER, PENDING_MARKER } from '@runlane/mcp-gateway/approvals';
import type { JsonRecord, RunEventData, RunResult } from '@runlane/shared';
import { LEGACY_NEW_PROJECT_KEY, NEW_PROJECT_KEY } from './new-project.ts';

interface Entry {
  url?: unknown;
  headers?: Record<string, string>;
}

/** Restriction the server puts on a run (PLAN 7.4); not part of the MCP configuration itself. */
export const RESTRICT_KEY = 'runlane_restrict';
/** Key of the Werkbank era; the server still sends both and an older runner only knows this one. */
export const LEGACY_RESTRICT_KEY = 'werkbank_restrict';
export type Restriction = 'plan' | 'every_step' | 'no_shell';

export const restrictionOf = (config: JsonRecord | null): Restriction | undefined => {
  const value = config?.[RESTRICT_KEY] ?? config?.[LEGACY_RESTRICT_KEY];
  return value === 'plan' || value === 'every_step' || value === 'no_shell' ? value : undefined;
};

const entries = (config: JsonRecord | null): [string, Entry][] =>
  Object.entries((config?.mcpServers as Record<string, Entry> | undefined) ?? {});

/** Secrets inside the configuration, for the redactor. */
export function mcpSecrets(config: JsonRecord | null): string[] {
  return entries(config).flatMap(([, entry]) =>
    Object.values(entry.headers ?? {}).map((value) => value.replace(/^Bearer /, '')),
  );
}

/**
 * The configuration for this machine. The server does not know under which address a runner reaches
 * it, so it sends its own endpoints as paths; they get the runner's server address here.
 */
export function localMcpConfig(config: JsonRecord, serverUrl: string | undefined): JsonRecord {
  const absolute = (path: string) => {
    if (!serverUrl) throw new Error('Die Adresse des Runlane-Servers ist unbekannt.');
    return serverUrl.replace(/\/+$/, '') + path;
  };
  const servers = entries(config).map(([name, entry]) => {
    if (typeof entry.url !== 'string' || !entry.url.startsWith('/')) return [name, entry];
    return [name, { ...entry, url: absolute(entry.url) }];
  });
  const {
    [RESTRICT_KEY]: _restrict,
    [LEGACY_RESTRICT_KEY]: _legacyRestrict,
    [NEW_PROJECT_KEY]: _newProject,
    [LEGACY_NEW_PROJECT_KEY]: _legacyNewProject,
    ...rest
  } = config;
  return { ...rest, mcpServers: Object.fromEntries(servers) };
}

/**
 * Notices in the event stream that the agent now waits for the human: a question or an approval.
 * Such a run is not finished, so nothing is tested or published yet.
 */
export class AskWatch {
  pending = false;
  #calls = new Set<string>();
  #plugin = new Set<string>();

  see(event: RunEventData): void {
    const waits = ['mcp__werkbank__ask_user', 'mcp__werkbank__request_approval'];
    if (event.type === 'tool_call' && waits.includes(event.payload.tool)) {
      this.#calls.add(event.payload.call_id);
    } else if (event.type === 'tool_call' && event.payload.tool.includes('werkbank-plugins')) {
      this.#plugin.add(event.payload.call_id);
    } else if (event.type === 'tool_result' && this.#calls.has(event.payload.call_id)) {
      if (!event.payload.is_error) this.pending = true;
    } else if (event.type === 'tool_result' && this.#plugin.has(event.payload.call_id)) {
      const output = JSON.stringify(event.payload.output);
      if (output.includes(PENDING_MARKER) || output.includes(LEGACY_PENDING_MARKER)) {
        this.pending = true;
      }
    } else if (event.type === 'status' && event.payload.status === 'running') {
      // A visible run got its answer and goes on in the same process (AP 5.1).
      this.pending = false;
    }
  }
}

/**
 * What the agent handed in with `report_result`. The server keeps it too, but the pull request is
 * opened by the runner before the server merges it, so the runner reads it from the events.
 */
export class ReportWatch {
  report: Pick<RunResult, 'summary' | 'open_points' | 'completed' | 'missing'> | null = null;
  #calls = new Map<string, NonNullable<ReportWatch['report']>>();

  see(event: RunEventData): void {
    // `mcp__werkbank__report_result` (Claude Code), `werkbank.report_result` (other CLIs).
    if (event.type === 'tool_call' && /werkbank[^a-z]+report_result$/i.test(event.payload.tool)) {
      const input = event.payload.input as Record<string, unknown> | null;
      if (typeof input?.summary !== 'string' || !input.summary.trim()) return;
      const points = Array.isArray(input.open_points)
        ? input.open_points.filter((p): p is string => typeof p === 'string')
        : [];
      this.#calls.set(event.payload.call_id, {
        summary: input.summary.trim(),
        ...(points.length > 0 ? { open_points: points } : {}),
        ...(typeof input.completed === 'boolean' ? { completed: input.completed } : {}),
        ...(input.completed === false && typeof input.missing === 'string'
          ? { missing: input.missing }
          : {}),
      });
    } else if (event.type === 'tool_result' && !event.payload.is_error) {
      this.report = this.#calls.get(event.payload.call_id) ?? this.report;
    }
  }
}
