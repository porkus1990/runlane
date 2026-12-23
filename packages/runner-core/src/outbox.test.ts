/** The durable outbox file of a run (HL-8). */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { resetEnvAliasState } from './env-alias.ts';
import { outboxLimits, readOutbox, RunOutbox } from './outbox.ts';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'outbox-'));
  path = join(dir, 'outbox.jsonl');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  resetEnvAliasState();
});

const event = (seq: number) => JSON.stringify({ type: 'event', run_id: 'r', seq, epoch: 3 });

describe('RunOutbox', () => {
  test('writes in groups, mode 0600, one line per message', () => {
    const outbox = new RunOutbox(path, () => {});
    outbox.add(0, event(0), false);
    outbox.add(1, event(1), false);
    // Grouped: nothing on disk before the group is flushed.
    expect(existsSync(path)).toBe(false);
    outbox.flush();
    expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(2);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    outbox.close();
  });

  test('a durable message flushes the group at once', () => {
    const outbox = new RunOutbox(path, () => {});
    outbox.add(0, event(0), false);
    outbox.add('finished', JSON.stringify({ type: 'finished', run_id: 'r' }), true);
    expect(readOutbox(path)!.pending.size).toBe(2);
    outbox.close();
  });

  test('acknowledged messages are not read back, the epoch is', () => {
    const outbox = new RunOutbox(path, () => {});
    for (const seq of [0, 1, 2]) outbox.add(seq, event(seq), false);
    outbox.ack(0);
    outbox.ack(1);
    outbox.close();
    const read = readOutbox(path)!;
    expect([...read.pending.keys()]).toEqual([2]);
    expect(read.epoch).toBe(3);
  });

  test('a torn last line is skipped', () => {
    const outbox = new RunOutbox(path, () => {});
    outbox.add(0, event(0), true);
    outbox.close();
    // Simulates a crash in the middle of a line.
    appendFileSync(path, '{"ref":1,"data":{"type":"ev');
    expect([...readOutbox(path)!.pending.keys()]).toEqual([0]);
  });

  test('remove deletes the file', () => {
    const outbox = new RunOutbox(path, () => {});
    outbox.add('finished', JSON.stringify({ type: 'finished' }), true);
    expect(existsSync(path)).toBe(true);
    outbox.ack('finished');
    outbox.remove();
    expect(existsSync(path)).toBe(false);
  });

  test('a file that cannot be written is reported once and given up', () => {
    mkdirSync(path); // A directory where the file should be.
    const errors: Error[] = [];
    const outbox = new RunOutbox(path, (error) => errors.push(error));
    outbox.add(0, event(0), true);
    outbox.add(1, event(1), true);
    expect(errors).toHaveLength(1);
    expect(outbox.failure).toBe(errors[0]);
    // Memory still holds the messages for the connection.
    expect(outbox.pending.size).toBe(2);
  });

  test('limits come from the environment, unusable values mean the defaults', () => {
    expect(outboxLimits({})).toEqual({ maxEvents: 20_000, maxBytes: 16 * 1024 * 1024 });
    expect(
      outboxLimits({ RUNLANE_RUNNER_EVENT_CAP: '50', RUNLANE_RUNNER_OUTBOX_MAX_MB: '2' }),
    ).toEqual({ maxEvents: 50, maxBytes: 2 * 1024 * 1024 });
    expect(
      outboxLimits({ RUNLANE_RUNNER_EVENT_CAP: '-1', RUNLANE_RUNNER_OUTBOX_MAX_MB: 'abc' }),
    ).toEqual({ maxEvents: 20_000, maxBytes: 16 * 1024 * 1024 });
  });
});
