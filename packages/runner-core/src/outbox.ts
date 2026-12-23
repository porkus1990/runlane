/**
 * Durable outbox of one run (HL-8): everything a run reports is appended to
 * `<dataDir>/runs/<runId>/outbox.jsonl` (mode 0600) before it counts as sent, and stays there until
 * the server acknowledges it. After a restart of the runner the unacknowledged lines are sent
 * again; the server stores a `seq` only once, so repeating is harmless.
 *
 * File format, one JSON object per line:
 *   {"ref":<seq>|"workspace"|"finished","data":{...wire message...}}
 *   {"ack":<seq>|"workspace"|"finished"}
 * The file is append-only. A torn last line (crash while writing) is skipped when reading.
 *
 * Writes are grouped: lines collect in memory and are written and fsynced together (size, count
 * or a short timer; a result always forces it). A crash can therefore lose the last fraction of
 * a second of log lines, never an acknowledged or a final message.
 */
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { readEnv } from './env-alias.ts';

export type Ref = number | 'workspace' | 'finished';

export const OUTBOX_FILE = 'outbox.jsonl';
export const DEFAULT_EVENT_CAP = 20_000;
export const DEFAULT_OUTBOX_MAX_MB = 16;
/** Unsent outboxes of earlier runner processes older than this are dropped with a warning. */
export const OUTBOX_MAX_AGE_DAYS = 7;

const GROUP_BYTES = 256 * 1024;
const GROUP_LINES = 64;
const GROUP_MS = 200;

export interface OutboxLimits {
  /** Most events (not counting the protected ones) a run keeps. */
  maxEvents: number;
  /** Most bytes of reports a run keeps in its file. */
  maxBytes: number;
}

function positive(value: string | undefined, fallback: number): number {
  const n = value?.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** `RUNLANE_RUNNER_EVENT_CAP` and `RUNLANE_RUNNER_OUTBOX_MAX_MB`; unusable values mean the defaults. */
export function outboxLimits(env: Record<string, string | undefined>): OutboxLimits {
  return {
    maxEvents: positive(readEnv(env, 'RUNNER_EVENT_CAP'), DEFAULT_EVENT_CAP),
    maxBytes: positive(readEnv(env, 'RUNNER_OUTBOX_MAX_MB'), DEFAULT_OUTBOX_MAX_MB) * 1024 * 1024,
  };
}

/** What a file still holds after the acknowledged lines are removed. */
export interface RecoveredOutbox {
  /** Unacknowledged messages in the order they were reported. */
  pending: Map<Ref, string>;
  /** Epoch stamped on the messages, if any. */
  epoch: number | undefined;
}

function isRef(value: unknown): value is Ref {
  return (
    (typeof value === 'number' && Number.isInteger(value) && value >= 0) ||
    value === 'workspace' ||
    value === 'finished'
  );
}

/** Reads an outbox file; unreadable lines are skipped. `null` if the file cannot be read. */
export function readOutbox(path: string): RecoveredOutbox | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const pending = new Map<Ref, string>();
  let epoch: number | undefined;
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line) as { ref?: unknown; data?: unknown; ack?: unknown };
      if (isRef(entry.ack)) pending.delete(entry.ack);
      else if (isRef(entry.ref) && entry.data && typeof entry.data === 'object') {
        pending.set(entry.ref, JSON.stringify(entry.data));
        const stamped = (entry.data as { epoch?: unknown }).epoch;
        if (typeof stamped === 'number') epoch = stamped;
      }
    } catch {
      // A torn line from a crash.
    }
  }
  return { pending, epoch };
}

export class RunOutbox {
  /** Reported but not yet acknowledged, in order; this is what a reconnect sends again. */
  readonly pending = new Map<Ref, string>();
  /** Events kept (counted against the cap) and bytes written. */
  events = 0;
  bytes = 0;
  /** Set after the first failed write: the file is given up, memory still delivers. */
  failure: Error | null = null;

  #path: string;
  #fd: number | null = null;
  #buffer: string[] = [];
  #bufferBytes = 0;
  #timer: NodeJS.Timeout | null = null;
  #onFailure: (error: Error) => void;

  constructor(path: string, onFailure: (error: Error) => void) {
    this.#path = path;
    this.#onFailure = onFailure;
  }

  /** Adopts messages read from an earlier file (they are on disk already). */
  adopt(recovered: RecoveredOutbox): void {
    for (const [ref, data] of recovered.pending) this.pending.set(ref, data);
  }

  /** Records a message. `durable` forces the write and fsync now (results, workspace). */
  add(ref: Ref, data: string, durable: boolean): void {
    this.pending.set(ref, data);
    this.#line(`{"ref":${JSON.stringify(ref)},"data":${data}}`);
    this.bytes += data.length;
    if (typeof ref === 'number') this.events++;
    if (durable) this.flush();
  }

  /** The server has the message: it is not sent again, not even after a restart. */
  ack(ref: Ref): void {
    if (!this.pending.delete(ref)) return;
    if (ref === 'finished') return;
    this.#line(`{"ack":${JSON.stringify(ref)}}`);
  }

  #line(line: string): void {
    if (this.failure) return;
    this.#buffer.push(line);
    this.#bufferBytes += line.length + 1;
    if (this.#buffer.length >= GROUP_LINES || this.#bufferBytes >= GROUP_BYTES) this.flush();
    else if (!this.#timer) {
      this.#timer = setTimeout(() => this.flush(), GROUP_MS);
      this.#timer.unref();
    }
  }

  /** Writes the collected lines and fsyncs once. A failure ends the use of the file. */
  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.failure || this.#buffer.length === 0) return;
    const text = `${this.#buffer.join('\n')}\n`;
    this.#buffer = [];
    this.#bufferBytes = 0;
    try {
      if (this.#fd === null) {
        this.#fd = openSync(this.#path, 'a', 0o600);
        // An older file may have been created with other rights.
        fchmodSync(this.#fd, 0o600);
      }
      writeSync(this.#fd, text);
      fsyncSync(this.#fd);
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
      this.#onFailure(this.failure);
    }
  }

  /** Flushes and releases the file but keeps it for the next start. */
  close(): void {
    this.flush();
    if (this.#fd !== null) {
      try {
        closeSync(this.#fd);
      } catch {
        // Nothing left to do for the descriptor.
      }
      this.#fd = null;
    }
  }

  /** Everything is acknowledged: the file is deleted. */
  remove(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#buffer = [];
    this.close();
    try {
      unlinkSync(this.#path);
    } catch {
      // Already gone.
    }
  }
}
