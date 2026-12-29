import { expect, test } from 'vitest';
import { nextStep } from './nextStep.ts';

const open = { state: 'open', url: 'u' };
const ok = { status: 'succeeded' as const, branch: 'b' };

test.each([
  ['a new card starts', { role: 'todo' }, 'start'],
  [
    'a working agent can only be stopped',
    { role: 'running', run: { status: 'running' } },
    'running',
  ],
  ['a question keeps the run open', { role: 'waiting', run: { status: 'needs_input' } }, 'running'],
  [
    'a finished pull request is reviewed, never restarted',
    { role: 'review', run: ok, pr: open },
    'review',
  ],
  ['also on a board without a review column', { role: 'running', run: ok, pr: open }, 'review'],
  ['a branch without pull request shows its changes', { role: 'review', run: ok }, 'changes'],
  [
    'a report is ticked off',
    { role: 'review', run: { status: 'succeeded', branch: null } },
    'finish',
  ],
  ['what waits for a person is ticked off', { role: 'waiting' }, 'finish'],
  [
    'a cancelled run starts again',
    { role: 'todo', run: { status: 'cancelled' }, pr: open },
    'restart',
  ],
  ['a failed action starts again', { role: 'waiting', run: { status: 'failed' } }, 'restart'],
  ['put back to be done again', { role: 'todo', run: ok, pr: open }, 'restart'],
  [
    'work moved to other cards goes on there',
    { role: 'waiting', run: { status: 'succeeded' }, openFollowUps: 2 },
    'follow',
  ],
  [
    'even if the card says it is done',
    { role: 'done', run: { status: 'succeeded' }, openFollowUps: 1 },
    'follow',
  ],
  ['done is done', { role: 'done', run: ok, pr: open }, 'done'],
  ['merged is done', { role: 'review', run: ok, pr: { ...open, state: 'merged' } }, 'done'],
] as const)('%s', (_name, input, step) => {
  expect(nextStep(input)).toBe(step);
});
