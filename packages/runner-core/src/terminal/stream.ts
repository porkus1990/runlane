/**
 * Redacts a terminal stream (PLAN 8.4) as well as a stream allows: secrets are found across escape
 * sequences and line wraps, and the last word of a chunk is held back shortly so that a secret split
 * between two chunks is still seen whole. A secret that the program itself breaks up with other
 * visible characters (boxes, indentation) is not recognised.
 */
import { REDACTED, type Redactor } from '@werkbank/shared';

// CSI, OSC, DCS/PM/APC, then every other escape.
const ESCAPE =
  // eslint-disable-next-line no-control-regex
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[P^_X][^\x1b]*\x1b\\|[ -/]*[0-~])|[\r\n]/g;

export function redactTerminal(text: string, redact: Redactor['redact']): string {
  // The visible characters and where each of them is in `text`.
  let plain = '';
  const at: number[] = [];
  let from = 0;
  const take = (to: number) => {
    for (let i = from; i < to; i++) at.push(i);
    plain += text.slice(from, to);
  };
  for (const match of text.matchAll(ESCAPE)) {
    take(match.index);
    from = match.index + match[0].length;
  }
  take(text.length);

  const clean = redact(plain);
  if (clean === plain) return text;
  const parts = clean.split(REDACTED);
  const hidden = new Set<number>();
  const starts = new Set<number>();
  let pos = parts[0]!.length;
  for (let i = 1; i < parts.length; i++) {
    const literal = parts[i]!;
    const last = i === parts.length - 1;
    if (!literal && !last) continue;
    const end = last ? plain.length - literal.length : plain.indexOf(literal, pos + 1);
    // Cannot tell which part was replaced: rather lose the formatting.
    if (end < pos) return clean;
    starts.add(at[pos]!);
    for (let j = pos; j < end; j++) hidden.add(at[j]!);
    pos = end + literal.length;
  }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (starts.has(i)) out += REDACTED;
    if (!hidden.has(i)) out += text[i];
  }
  return out;
}

/** An unfinished escape sequence or a word at the end of a chunk. */
// eslint-disable-next-line no-control-regex
const OPEN_END = /(?:\x1b[^A-Za-z~\x07\x1b]{0,64}|[\w./+=:@-]{1,512})$/;
const MAX_BUFFER = 64 * 1024;

export interface TerminalStream {
  push(data: string): void;
  /** Sends everything that is held back. */
  flush(): void;
}

export function createTerminalStream(
  redact: Redactor['redact'],
  emit: (data: string) => void,
  { delayMs = 40, idleMs = 300 } = {},
): TerminalStream {
  let buffer = '';
  let soon: NodeJS.Timeout | undefined;
  let idle: NodeJS.Timeout | undefined;
  const send = (keep: number) => {
    const head = buffer.slice(0, buffer.length - keep);
    buffer = buffer.slice(head.length);
    if (head) emit(redactTerminal(head, redact));
  };
  const flush = () => {
    clearTimeout(soon);
    clearTimeout(idle);
    soon = undefined;
    send(0);
  };
  const partial = () => {
    soon = undefined;
    send(OPEN_END.exec(buffer)?.[0].length ?? 0);
  };
  return {
    push(data) {
      buffer += data;
      if (buffer.length > MAX_BUFFER) partial();
      else soon ??= setTimeout(partial, delayMs);
      clearTimeout(idle);
      idle = setTimeout(flush, idleMs);
    },
    flush,
  };
}
