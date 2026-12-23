import type { WorkCard } from '@runlane/shared/workspace';
import { expect, test } from 'vitest';
import { needsYou } from '../components/home/inbox.ts';
import { targetColumn } from './lanes.ts';
import { lane } from './workspace.ts';

const columns = [
  { role: 'ready', name: 'b' },
  { role: 'backlog', name: 'a' },
  { role: 'waiting', name: 'w' },
  { role: 'done', name: 'z' },
] as const;

test('a lane maps to the column of the preferred role, or to none', () => {
  expect(targetColumn([...columns], 'open')?.name).toBe('a');
  expect(targetColumn([...columns], 'done')?.name).toBe('z');
  expect(targetColumn([...columns], 'running')).toBeUndefined();
  // A waiting column is no decision, so nothing is moved there as "needs you".
  expect(targetColumn([...columns], 'attention')).toBeUndefined();
});

test('"needs you" on the board is what the inbox counts', () => {
  const card = (values: Partial<WorkCard>) =>
    ({ role: 'todo', status: null, pending: false, blocked: false, ...values }) as WorkCard;
  const cases: [WorkCard, ReturnType<typeof lane>][] = [
    [card({ role: 'waiting' }), 'open'],
    [card({ role: 'blocked' }), 'open'],
    [card({ status: 'queued', queueReason: 'busy' }), 'running'],
    [card({ status: 'queued', queueReason: 'budget' }), 'attention'],
    [card({ role: 'review' }), 'attention'],
    [card({ status: 'needs_input' }), 'attention'],
    [card({ role: 'done' }), 'done'],
  ];
  for (const [value, expected] of cases) {
    expect(lane(value)).toBe(expected);
    expect(lane(value) === 'attention').toBe(!!needsYou(value));
  }
});
