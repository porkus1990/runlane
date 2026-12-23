import { describe, expect, test } from 'vitest';
import type { ProjectLink, SyncConflict } from './api.ts';
import {
  cardOrigin,
  conflictCardIds,
  errorKey,
  groupConflicts,
  openConflictTotal,
  runCounts,
  runSeconds,
  safeHttpUrl,
} from './view.ts';

const link = (id: string, open: number): ProjectLink =>
  ({
    id,
    source: { id: 's', name: 'Team-Tracker', connector: 'fake' },
    board: { id: 'b', external_board_id: 'x', name: 'Backlog' },
    open_conflicts: open,
  }) as ProjectLink;

const conflict = (id: string, card: string | null, state: 'open' | 'resolved' = 'open') =>
  ({ id, card_id: card, state, field: 'title' }) as SyncConflict;

describe('safeHttpUrl', () => {
  test('keeps http and https only', () => {
    expect(safeHttpUrl('https://example.org/a?b=1')).toBe('https://example.org/a?b=1');
    expect(safeHttpUrl('http://example.org/')).toBe('http://example.org/');
    for (const bad of [
      'javascript:alert(1)',
      ' javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      '/relative',
      '',
      null,
      42,
      'https://' + 'a'.repeat(2100),
    ]) {
      expect(safeHttpUrl(bad)).toBeNull();
    }
  });
});

describe('cardOrigin', () => {
  test('names source and board from the links, drops an unsafe URL', () => {
    const origin = cardOrigin(
      { provider: 'sync', type: 'fake', id: '1', link_id: 'l1', url: 'javascript:alert(1)' },
      [link('l1', 0)],
    );
    expect(origin).toEqual({ linkId: 'l1', source: 'Team-Tracker', board: 'Backlog', url: null });
  });
  test('falls back to the connector name, ignores other providers', () => {
    expect(
      cardOrigin(
        { provider: 'sync', type: 'fake', id: '1', link_id: 'gone', url: 'https://e.org/' },
        [],
      ),
    ).toEqual({ linkId: 'gone', source: 'fake', board: null, url: 'https://e.org/' });
    expect(cardOrigin({ provider: 'github', type: 'issue', id: '1' }, [])).toBeNull();
    expect(cardOrigin(null, [])).toBeNull();
  });
});

describe('runs and conflicts', () => {
  test('duration and counters', () => {
    expect(
      runSeconds({ started_at: '2026-01-01T00:00:00Z', finished_at: '2026-01-01T00:00:07Z' }),
    ).toBe(7);
    expect(runSeconds({ started_at: '2026-01-01T00:00:00Z', finished_at: null })).toBeNull();
    expect(runSeconds({ started_at: 'x', finished_at: 'y' })).toBeNull();
    expect(runCounts({ counts: { created: 2, conflicts: 1, junk: 9 } })).toEqual({
      created: 2,
      updated: 0,
      archived: 0,
      conflicts: 1,
      pushed: 0,
    });
  });
  test('error codes map to known keys only', () => {
    expect(errorKey('unauthorized')).toBe('unauthorized');
    expect(errorKey('<script>')).toBe('unknown');
  });
  test('badge total, grouping by card, open only', () => {
    expect(openConflictTotal([link('a', 2), link('b', 1)])).toBe(3);
    expect(openConflictTotal(undefined)).toBe(0);
    const list = [
      conflict('1', 'c1'),
      conflict('2', 'c2'),
      conflict('3', 'c1'),
      conflict('4', 'c2', 'resolved'),
    ];
    const groups = groupConflicts(list);
    expect(groups.map((g) => [g.cardId, g.conflicts.map((c) => c.id)])).toEqual([
      ['c1', ['1', '3']],
      ['c2', ['2']],
    ]);
    expect([...conflictCardIds(list)].sort()).toEqual(['c1', 'c2']);
  });
});
