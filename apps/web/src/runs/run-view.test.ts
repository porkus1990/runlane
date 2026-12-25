/** What the run view derives from stored events. */
import { describe, expect, test } from 'vitest';
import type { RunEventRecord } from '@runlane/shared';
import { formatDuration, isWorking, totalTokens } from './format.ts';
import { buildTimeline, endsStream, terminalHint, type TimelineItem } from './timeline.ts';

const event = (seq: number, type: string, payload: object) =>
  ({ seq, type, payload, created_at: `t${seq}` }) as unknown as RunEventRecord;

describe('timeline', () => {
  test('pairs a result with its call and keeps an orphan result visible', () => {
    const items = buildTimeline([
      event(1, 'tool_call', { call_id: 'a', tool: 'read', input: { p: 1 } }),
      event(2, 'tool_result', { call_id: 'a', output: 'ok' }),
      event(3, 'tool_result', { call_id: 'gone', output: 'x', is_error: true }),
    ]);
    expect(items).toEqual([
      {
        seq: 1,
        kind: 'tool',
        tool: 'read',
        input: { p: 1 },
        result: { output: 'ok', isError: false },
      },
      {
        seq: 3,
        kind: 'tool',
        tool: '?',
        input: undefined,
        result: { output: 'x', isError: true },
      },
    ]);
  });

  test('hides debug lines and usage, and tolerates missing texts', () => {
    const items = buildTimeline([
      event(1, 'log', { level: 'debug', message: 'x' }),
      event(2, 'usage', {}),
      event(3, 'log', { level: 'warn', message: 7 }),
      event(4, 'message', {}),
      event(5, 'status', { status: 'failed', reason: '' }),
      event(6, 'status', { status: 'failed', reason: 'weil' }),
      event(7, 'approval', { status: 'granted' }),
      event(8, 'artifact', { name: 'bericht.md' }),
      event(9, 'unknown', {}),
    ]);
    expect(items).toEqual([
      { seq: 3, kind: 'log', level: 'warn', message: '' },
      { seq: 4, kind: 'message', role: '', text: '', at: 't4' },
      { seq: 5, kind: 'status', status: 'failed', reason: null, at: 't5' },
      { seq: 6, kind: 'status', status: 'failed', reason: 'weil', at: 't6' },
      { seq: 7, kind: 'note', type: 'approval', name: 'granted' },
      { seq: 8, kind: 'note', type: 'artifact', name: 'bericht.md' },
    ]);
  });

  test('only a final status ends the stream', () => {
    expect(endsStream(event(1, 'status', { status: 'succeeded' }))).toBe(true);
    expect(endsStream(event(1, 'status', { status: 'running' }))).toBe(false);
    expect(endsStream(event(1, 'log', { status: 'succeeded' }))).toBe(false);
  });

  test('the newest terminal line says where the run is visible', () => {
    const log = (message: string) =>
      ({ seq: 1, kind: 'log', level: 'info', message }) as TimelineItem;
    expect(terminalHint([log('anderes')])).toBeNull();
    expect(
      terminalHint([
        log('Im Terminal sichtbar: alt'),
        log('Im Terminal sichtbar: tmux-Sitzung x. Öffnen: tmux attach -t x'),
        log('fertig'),
      ]),
    ).toEqual({ place: 'tmux-Sitzung x.', command: 'tmux attach -t x', web: false });
    expect(terminalHint([log('Im Terminal sichtbar: Web-Terminal.')])).toEqual({
      place: 'Web-Terminal.',
      command: null,
      web: true,
    });
  });
});

describe('formatting', () => {
  test.each([
    [400, '0 s'],
    [59_000, '59 s'],
    [61_000, '1 min 1 s'],
    [3_720_000, '1 h 2 min'],
  ])('%i ms reads %s', (ms, text) => expect(formatDuration(ms)).toBe(text));

  test('adds up every kind of token, missing ones as zero', () => {
    expect(totalTokens({} as never)).toBe(0);
    expect(
      totalTokens({
        input_tokens: 1,
        output_tokens: 2,
        cache_read_tokens: 3,
        cache_write_tokens: 4,
      } as never),
    ).toBe(10);
  });

  test('a waiting run is not working', () => {
    expect(['claimed', 'preparing', 'running'].every((s) => isWorking(s as never))).toBe(true);
    expect(isWorking('queued')).toBe(false);
  });
});
