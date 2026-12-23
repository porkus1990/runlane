import { expect, test } from 'vitest';
import { targetColumn } from './lanes.ts';

const columns = [
  { role: 'ready', name: 'b' },
  { role: 'backlog', name: 'a' },
  { role: 'done', name: 'z' },
] as const;

test('a lane maps to the column of the preferred role, or to none', () => {
  expect(targetColumn([...columns], 'open')?.name).toBe('a');
  expect(targetColumn([...columns], 'done')?.name).toBe('z');
  expect(targetColumn([...columns], 'running')).toBeUndefined();
});
