import { appendFileSync, chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Redactor, ToolEffect } from '@runlane/shared';

export interface CallRecord {
  at: string;
  run_id: string;
  tool: string;
  effect: ToolEffect | null;
  /** `hidden`: not released for this card. */
  decision: 'allowed' | 'approved' | 'denied' | 'hidden' | 'unavailable';
  status: 'ok' | 'error' | null;
  duration_ms: number;
  input: unknown;
  note: string | null;
}

export type CallLog = (record: CallRecord) => void;

export function fileCallLog(path: string | null, redactor: Redactor): CallLog {
  if (!path) return () => {};
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // `mode` below only applies to a new file.
  if (existsSync(path)) chmodSync(path, 0o600);
  return (record) => {
    appendFileSync(path, `${redactor.redact(JSON.stringify(record))}\n`, { mode: 0o600 });
  };
}
