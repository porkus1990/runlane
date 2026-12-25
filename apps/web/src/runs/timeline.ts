/** Turns the stored events of a run into what the run view shows. */
import {
  isFinalStatus,
  parseSystemText,
  type RunEventRecord,
  type RunStatus,
  type SystemText,
} from '@runlane/shared';

export type TimelineItem =
  | { seq: number; kind: 'message'; role: string; text: string; at: string }
  | {
      seq: number;
      kind: 'tool';
      tool: string;
      input: unknown;
      result: { output: unknown; isError: boolean } | null;
    }
  | {
      seq: number;
      kind: 'status';
      status: RunStatus;
      reason: string | null;
      at: string;
      /** Code of `reason`, if Runlane wrote it. */
      system?: SystemText;
    }
  | { seq: number; kind: 'log'; level: string; message: string; system?: SystemText }
  | { seq: number; kind: 'note'; type: 'approval' | 'artifact'; name: string };

const text = (value: unknown) => (typeof value === 'string' ? value : '');

const systemOf = (payload: Record<string, unknown>): SystemText | undefined =>
  parseSystemText({ code: payload.code, params: payload.params }) ?? undefined;
const withSystem = (system: SystemText | undefined) => (system ? { system } : {});

export function buildTimeline(events: RunEventRecord[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  const calls = new Map<string, Extract<TimelineItem, { kind: 'tool' }>>();
  /** A reason in words is often also a log line, which then carries its code. */
  const coded = new Map<string, SystemText>();
  for (const { type, payload } of events) {
    const system = type === 'log' ? systemOf(payload) : undefined;
    if (system) coded.set(text(payload.message), system);
  }
  for (const { seq, type, payload, created_at: at } of events) {
    switch (type) {
      case 'message':
        items.push({
          seq,
          kind: 'message',
          role: text(payload.role),
          text: text(payload.text),
          at,
        });
        break;
      case 'tool_call': {
        const item = {
          seq,
          kind: 'tool' as const,
          tool: text(payload.tool),
          input: payload.input,
          result: null,
        };
        calls.set(text(payload.call_id), item);
        items.push(item);
        break;
      }
      case 'tool_result': {
        const call = calls.get(text(payload.call_id));
        const result = { output: payload.output, isError: payload.is_error === true };
        if (call) call.result = result;
        else items.push({ seq, kind: 'tool', tool: '?', input: undefined, result });
        break;
      }
      case 'status':
        items.push({
          seq,
          kind: 'status',
          status: payload.status as RunStatus,
          reason: text(payload.reason) || null,
          at,
          ...withSystem(systemOf(payload) ?? coded.get(text(payload.reason))),
        });
        break;
      case 'log':
        if (payload.level !== 'debug') {
          items.push({
            seq,
            kind: 'log',
            level: text(payload.level),
            message: text(payload.message),
            ...withSystem(systemOf(payload)),
          });
        }
        break;
      case 'approval':
      case 'artifact':
        items.push({
          seq,
          kind: 'note',
          type,
          name: text(type === 'artifact' ? payload.name : payload.status),
        });
        break;
      // Usage is shown from the run itself.
      case 'usage':
        break;
    }
  }
  return items;
}

/** The stream stays open after the end; the client closes it on a final status. */
export const endsStream = (event: RunEventRecord) =>
  event.type === 'status' && isFinalStatus(event.payload.status as RunStatus);

/** `TERMINAL_LOG_PREFIX` of `@runlane/runner-core`, which is a Node package the web cannot load. */
const TERMINAL_PREFIX = 'Im Terminal sichtbar: ';
/** `WEB_TERMINAL_LOCATION`: shown in the run view itself (AP 5.2). */
const WEB_TERMINAL = 'Web-Terminal.';

export interface TerminalHint {
  /** Where the run can be seen. */
  place: string;
  /** Command for the machine of the runner. */
  command: string | null;
  /** A web terminal of the run view. */
  web: boolean;
}

/** The newest terminal a run of AP 5.1 named (docs/handoff/5.1.md). */
export function terminalHint(items: TimelineItem[]): TerminalHint | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind !== 'log' || !item.message.startsWith(TERMINAL_PREFIX)) continue;
    const rest = item.message.slice(TERMINAL_PREFIX.length);
    const [place = rest, command] = rest.split('Öffnen: ');
    return {
      place: place.trim(),
      command: command?.trim() ?? null,
      web: place.trim() === WEB_TERMINAL,
    };
  }
  return null;
}
