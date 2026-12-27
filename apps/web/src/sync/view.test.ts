import de from '../i18n/de/sync.json';
import en from '../i18n/en/sync.json';
import { describe, expect, test } from 'vitest';
import type { ProjectLink, SyncConflict, SyncHint } from './api.ts';
import {
  cardOrigin,
  conflictCardIds,
  errorKey,
  groupConflicts,
  openCounts,
  runCounts,
  runSeconds,
  safeHttpUrl,
  canTake,
  selectedHintIds,
  splitByRule,
  splitHints,
  usesHints,
  hintRows,
  suggestedDirection,
  syncCounts,
  unsentReason,
  canEnableReport,
  seenHints,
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
    expect(openCounts([link('a', 2), link('b', 1)])).toEqual({ hints: 0, conflicts: 3 });
    expect(openCounts(undefined)).toEqual({ hints: 0, conflicts: 0 });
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

const leading = (id: string, open: number): ProjectLink => ({
  ...link(id, open),
  conflict_rule: 'runlane_leads',
});

const hint = (
  id: string,
  field: string,
  external_error: SyncHint['external_error'] = null,
): SyncHint => ({
  id,
  field,
  local: 'a',
  external: external_error ? null : 'b',
  external_error,
  seen: `seen-${id}`,
  local_changed: false,
});

describe('hints', () => {
  test('only links where Runlane leads count as hints', () => {
    const links = [leading('a', 2), { ...link('b', 1), conflict_rule: 'manual' as const }];
    expect(usesHints(links[0])).toBe(true);
    expect(usesHints(links[1])).toBe(false);
    expect(usesHints(undefined)).toBe(false);
    expect(openCounts(links)).toEqual({ hints: 2, conflicts: 1 });
    const entry = (id: string, link_id: string) => ({ ...conflict(id, 'c'), link_id });
    const split = splitByRule([entry('1', 'a'), entry('2', 'b'), entry('3', 'gone')], links);
    expect(split.hints.map((c) => c.id)).toEqual(['1']);
    expect(split.conflicts.map((c) => c.id)).toEqual(['2', '3']);
  });
  test('deletion is separate, everything else starts selected', () => {
    const list = [hint('1', 'title'), hint('2', 'deleted'), hint('3', 'text')];
    const { deleted, fields } = splitHints(list);
    expect(deleted?.id).toBe('2');
    expect(selectedHintIds(fields, new Map())).toEqual(['1', '3']);
    expect(selectedHintIds(fields, new Map([['1', false]]))).toEqual(['3']);
    expect(splitHints([]).deleted).toBeNull();
  });
  test('taking over needs a readable selection', () => {
    const list = [hint('1', 'title'), hint('2', 'text', 'unreadable')];
    expect(canTake(list, ['1'])).toBe(true);
    expect(canTake(list, ['1', '2'])).toBe(false);
    expect(canTake(list, [])).toBe(false);
  });
});

describe('own changes, unsent changes and directions', () => {
  test('a field changed here is not preselected until it is ticked', () => {
    const own = { ...hint('1', 'title'), local_changed: true };
    expect(selectedHintIds([own, hint('2', 'text')], new Map())).toEqual(['2']);
    expect(selectedHintIds([own], new Map([['1', true]]))).toEqual(['1']);
  });
  test('counts come from the overview where Runlane leads everything', () => {
    const cards = [
      { card_id: 'c1', hints: 2, unsent: 0 },
      { card_id: 'c2', hints: 0, unsent: 1 },
    ];
    expect(syncCounts([leading('a', 9)], cards)).toEqual({ hints: 2, conflicts: 0, unsent: 1 });
    expect(syncCounts([leading('a', 1), link('b', 3)], cards)).toEqual({
      hints: 1,
      conflicts: 3,
      unsent: 1,
    });
    expect(syncCounts([leading('a', 4)], undefined)).toEqual({ hints: 4, conflicts: 0, unsent: 0 });
  });
  test('cards with only unsent changes are listed too', () => {
    const rows = hintRows(
      [conflict('1', 'c1')],
      [
        { card_id: 'c1', hints: 1, unsent: 1 },
        { card_id: 'c2', hints: 0, unsent: 2 },
      ],
    );
    expect(rows.map((r) => [r.cardId, r.conflicts.length, r.unsent])).toEqual([
      ['c1', 1, 1],
      ['c2', 0, 2],
    ]);
  });
  test('two directions only where the source can write and a profile is chosen', () => {
    expect(suggestedDirection(['pull', 'push'], 'personal-cockpit')).toBe('two_way');
    expect(suggestedDirection(['pull', 'push'], '')).toBe('import');
    expect(suggestedDirection(['pull'], 'x')).toBe('import');
    expect(suggestedDirection(undefined, 'x')).toBe('import');
  });
  test('unknown reasons get the general sentence', () => {
    expect(unsentReason('waiting_review')).toBe('waiting_review');
    expect(unsentReason('<x>')).toBe('other');
  });
});

describe('way back and what was seen', () => {
  test('offered only where bringing in could also report back', () => {
    const at = (direction: 'import' | 'two_way', writable: string[], closed: string[] = []) => ({
      direction,
      mapping: { ...link('a', 0).mapping, writable, protected: closed },
    });
    expect(canEnableReport(at('import', ['role']), ['pull', 'push'])).toBe(true);
    expect(canEnableReport(at('two_way', ['role']), ['pull', 'push'])).toBe(false);
    expect(canEnableReport(at('import', ['role']), ['pull'])).toBe(false);
    expect(canEnableReport(at('import', []), ['pull', 'push'])).toBe(false);
    expect(canEnableReport(at('import', ['role'], ['role']), ['push'])).toBe(false);
    expect(canEnableReport(at('import', ['role']), undefined)).toBe(false);
  });
  test('a decision names the chosen hints with their marks', () => {
    expect(seenHints([hint('1', 'title'), hint('2', 'text')], ['2'])).toEqual([
      { id: '2', seen: 'seen-2' },
    ]);
  });
  test('the new reasons have their own sentences', () => {
    expect(unsentReason('import_only')).toBe('import_only');
    expect(unsentReason('gone')).toBe('gone');
  });
});

describe('a decision that came too late', () => {
  test('says that the card or the source changed, without claiming which', () => {
    expect(de.errors.hint_stale).toBe(
      'Karte oder Quelle haben sich inzwischen geändert. Hier stehen die neuen Werte.',
    );
    expect(en.errors.hint_stale).toBe(
      'The card or the source changed in the meantime. These are the new values.',
    );
  });
});
