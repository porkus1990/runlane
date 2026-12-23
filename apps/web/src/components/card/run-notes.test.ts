import type { CardEvent } from '@runlane/shared';
import { describe, expect, it } from 'vitest';
import { runNotes } from './run-notes.ts';

const events = (...list: [string, Record<string, unknown>?][]) =>
  list.map(([type, payload = {}], i) => ({ id: String(i), type, payload }) as unknown as CardEvent);

describe('runNotes', () => {
  it('marks red checks until another run is queued or the result is accepted', () => {
    const red: [string, Record<string, unknown>] = ['checks_failed', { source: 'ci' }];
    expect(runNotes(events(red)).red).toBe('ci');
    expect(runNotes(events(['checks_failed', { source: 'tests' }])).red).toBe('tests');
    expect(runNotes(events(red, ['run_queued'])).red).toBeNull();
    expect(runNotes(events(red, ['accepted'])).red).toBeNull();
  });

  it('reports a lost connection only while it is not restored or given up', () => {
    const lost: [string, Record<string, unknown>] = ['connection_lost', { run_id: 'r1' }];
    expect(runNotes(events(lost)).lost).toBe('r1');
    for (const end of ['connection_restored', 'run_lost'])
      expect(runNotes(events(lost, [end, { run_id: 'r1' }])).lost).toBeNull();
    expect(runNotes(events(lost, ['connection_restored', { run_id: 'r2' }])).lost).toBe('r1');
  });

  it('takes the latest findings, criteria and suggestion', () => {
    const finding = { severity: 'major', file: 'a.ts', title: 'T', detail: 'D' };
    const notes = runNotes(
      events(
        ['review_result', { findings: [] }],
        ['review_result', { findings: [finding] }],
        ['criteria_result', { criteria: [{ index: 1, text: 'x', status: 'unclear' }] }],
        ['criteria_suggested', { criteria: ['y'] }],
        ['criteria_requested'],
      ),
    );
    expect(notes.findings).toEqual([finding]);
    expect(notes.criteria).toHaveLength(1);
    expect(notes.suggestion).toEqual(['y']);
    expect(notes.pending).toBe(true);
    expect(runNotes([]).findings).toBeUndefined();
    expect(runNotes(events(['review_result', { findings: null }])).findings).toBeNull();
  });
});
