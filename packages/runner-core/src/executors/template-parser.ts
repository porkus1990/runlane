/** Turns the output of a CLI into normalised run events, following the rules of its template. */
import type { RunEventData, RunUsage } from '@werkbank/shared';
import type { CliTemplate, Rule } from './template.ts';

type Match = Record<string, unknown>;

function get(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => {
    if (!value || typeof value !== 'object') return undefined;
    return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
  }, source);
}

/** See `path` in `template.ts`. */
export function pick(source: unknown, path: string): unknown {
  if (path.includes('+')) {
    return path
      .split('+')
      .map((part) => get(source, part))
      .filter((value) => value !== undefined && value !== null)
      .join('.');
  }
  for (const part of path.split('|')) {
    const value = get(source, part);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

export function matches(source: unknown, when: Match): boolean {
  return Object.entries(when).every(([path, expected]) => {
    const actual = get(source, path);
    return Array.isArray(expected) ? expected.includes(actual) : actual === expected;
  });
}

const asText = (value: unknown): string =>
  typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export const stripAnsi = (text: string): string => text.replace(ANSI, '');

const USAGE_KEYS = [
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'cost_usd',
  'duration_ms',
] as const;
const SUMMARY_MAX = 4000;

export class OutputParser {
  sessionRef: string | null = null;
  /** Last message of the agent; used as summary. */
  lastMessage = '';
  usage: RunUsage | null = null;
  done = false;
  fatalError: string | null = null;

  #template: CliTemplate;
  #resumed: boolean;
  #emit: (event: RunEventData) => void;
  #delta = '';

  constructor(template: CliTemplate, resumed: boolean, emit: (event: RunEventData) => void) {
    this.#template = template;
    this.#resumed = resumed;
    this.#emit = emit;
  }

  line(raw: string): void {
    const line = stripAnsi(raw).trimEnd();
    if (!line.trim()) return;
    if (this.#template.output === 'text') {
      this.lastMessage = `${this.lastMessage}\n${line}`.trim().slice(-SUMMARY_MAX);
      this.#emit({ type: 'message', payload: { role: 'assistant', text: line } });
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      this.#emit({ type: 'log', payload: { level: 'debug', message: line } });
      return;
    }
    for (const rule of this.#template.rules) {
      if (matches(data, rule.when)) this.#apply(rule, data);
    }
  }

  flush(): void {
    if (!this.#delta) return;
    const text = this.#delta;
    this.#delta = '';
    this.#message(text);
  }

  #message(text: string): void {
    this.lastMessage = text.slice(-SUMMARY_MAX);
    this.#emit({ type: 'message', payload: { role: 'assistant', text } });
  }

  #apply(rule: Rule, data: unknown): void {
    if (rule.emit === 'session') {
      const id = asText(pick(data, rule.id));
      if (id) this.sessionRef = id;
      return;
    }
    if (rule.emit === 'message' && rule.delta) {
      this.#delta += asText(pick(data, rule.text));
      return;
    }
    this.flush();
    switch (rule.emit) {
      case 'message': {
        const text = asText(pick(data, rule.text));
        if (text) this.#message(text);
        return;
      }
      case 'tool_call':
      case 'tool_result':
      case 'tool': {
        const call_id = asText(pick(data, rule.id));
        if (rule.emit !== 'tool_result') {
          // `=name` is a fixed name.
          const tool = rule.name.startsWith('=')
            ? rule.name.slice(1)
            : asText(pick(data, rule.name));
          const input = rule.input ? pick(data, rule.input) : null;
          this.#emit({ type: 'tool_call', payload: { call_id, tool, input: input ?? null } });
        }
        if (rule.emit !== 'tool_call') {
          const output = rule.output ? pick(data, rule.output) : null;
          const is_error = rule.failed_when ? matches(data, rule.failed_when) : false;
          this.#emit({
            type: 'tool_result',
            payload: { call_id, output: output ?? null, is_error },
          });
        }
        return;
      }
      case 'usage': {
        const total: RunUsage = { ...this.usage };
        for (const key of USAGE_KEYS) {
          const path = rule[key];
          if (!path) continue;
          if (
            this.#resumed &&
            this.#template.usage_cumulative_on_resume &&
            key.endsWith('tokens')
          ) {
            continue;
          }
          const value = pick(data, path);
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
          const sum = (total[key] ?? 0) + value;
          total[key] = key === 'cost_usd' ? sum : Math.round(sum);
        }
        if (Object.keys(total).length === 0) return;
        this.usage = total;
        this.#emit({ type: 'usage', payload: total });
        return;
      }
      case 'error': {
        const message = asText(pick(data, rule.text)) || 'Unbekannter Fehler';
        if (rule.fatal) this.fatalError = message;
        this.#emit({ type: 'log', payload: { level: rule.fatal ? 'error' : 'warn', message } });
        return;
      }
      case 'done':
        this.done = true;
    }
  }
}
