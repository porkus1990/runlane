import { createRedactor, REDACTED, type ServerEvent } from '@runlane/shared';
import { expect, test } from 'vitest';
import { EventHub } from '../events.ts';
import type { AppContext } from '../context.ts';
import { releaseEndedRuns } from './release.ts';

test('the gateway of a run is dropped when it ends or waits, not while it works', () => {
  const events = new EventHub();
  const ctx = { events } as unknown as AppContext;
  const dropped: string[] = [];
  const stop = releaseEndedRuns(ctx, (id) => dropped.push(id));
  const publish = (id: string, status: string) =>
    events.publish({
      type: 'run.updated',
      project_id: 'p',
      data: { run: { id, status } },
    } as ServerEvent);
  publish('a', 'running');
  publish('b', 'succeeded');
  publish('c', 'needs_input');
  expect(dropped).toEqual(['b', 'c']);
  stop();
  publish('d', 'failed');
  expect(dropped).toEqual(['b', 'c']);
});

test('the redactor forgets a removed value and keeps the longest first', () => {
  const redactor = createRedactor();
  redactor.addSecret('synthetic-short');
  expect(redactor.redact('a synthetic-short b')).toBe(`a ${REDACTED} b`);
  redactor.addSecret('synthetic-short-and-long');
  expect(redactor.redact('synthetic-short-and-long')).toBe(REDACTED);
  redactor.removeSecret('synthetic-short-and-long');
  redactor.removeSecret('synthetic-short');
  expect(redactor.redact('synthetic-short')).toBe('synthetic-short');
});
