import { expect, test } from 'vitest';
import type { RunEventRecord, RunEventType } from '@werkbank/shared';
import { buildTimeline, endsStream, terminalHint } from './timeline.ts';

let seq = 0;
const event = (type: RunEventType, payload: Record<string, unknown>) =>
  ({
    id: String(++seq),
    run_id: 'run',
    seq,
    type,
    payload,
    created_at: '2026-12-12T10:00:00.000Z',
    updated_at: '2026-12-12T10:00:00.000Z',
  }) as RunEventRecord;

test('pairs tool calls with their results and hides debug logs and usage', () => {
  const items = buildTimeline([
    event('tool_call', { call_id: 'a', tool: 'Bash', input: { command: 'ls' } }),
    event('log', { level: 'debug', message: 'leise' }),
    event('usage', { cost_usd: 1 }),
    event('tool_result', { call_id: 'a', output: 'x', is_error: true }),
  ]);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ tool: 'Bash', result: { output: 'x', isError: true } });
});

test('a final status ends the stream', () => {
  expect(endsStream(event('status', { status: 'needs_input' }))).toBe(false);
  expect(endsStream(event('status', { status: 'cancelled' }))).toBe(true);
});

test('finds the terminal an event names', () => {
  const log = (message: string) => event('log', { level: 'info', message });
  expect(terminalHint(buildTimeline([log('herdr ist nicht erreichbar')]))).toBeNull();
  const items = buildTimeline([
    log('Im Terminal sichtbar: Workspace DEMO-1. Öffnen: herdr workspace focus wJ'),
    log('weiter'),
  ]);
  expect(terminalHint(items)).toEqual({
    place: 'Workspace DEMO-1.',
    command: 'herdr workspace focus wJ',
    web: false,
  });
  expect(terminalHint(buildTimeline([log('Im Terminal sichtbar: Web-Terminal.')]))).toMatchObject({
    web: true,
  });
});
