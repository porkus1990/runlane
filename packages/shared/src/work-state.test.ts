import { expect, test } from 'vitest';
import {
  EXIT_REASONS,
  WORK_CODES,
  WORK_REASONS,
  workState,
  type WorkStateInput,
} from './work-state.ts';

const rights = { owner: true, develop: true, review: true, answer: true };
function input(patch: Partial<WorkStateInput> & { reason?: string; state?: string } = {}) {
  const { reason = 'queued', state = 'decision', ...rest } = patch;
  return {
    order: { state, reason },
    run: null,
    cancelledBy: null,
    queueReason: null,
    pr: null,
    role: 'todo',
    approval: null,
    pluginPending: false,
    rights,
    ...rest,
  } satisfies WorkStateInput;
}
const run = (status: NonNullable<WorkStateInput['run']>['status'], exit_reason?: string) => ({
  status,
  exit_reason: exit_reason ?? null,
});
const pr = { state: 'open', mergeable: true } as const;

test.each(Object.entries(WORK_REASONS).filter(([, id]) => id !== null))(
  'the reason %s belongs to the state %s',
  (reason, id) => {
    const status =
      id === 'ask' ? (reason === 'question' ? 'needs_input' : 'awaiting_approval') : null;
    const found = workState(
      input({
        reason,
        state: id === 'done' ? 'done' : 'decision',
        run: status ? run(status) : null,
        role: id === 'done' ? 'done' : 'todo',
      }),
    );
    // A reason "running", "question" or "approval" without its run is not shown as such.
    expect(found?.id).toBe(id);
    expect(found?.needsYou).toBe(['merge', 'ask', 'you'].includes(id!));
    expect(WORK_CODES).toContain(found?.code);
  },
);

test('buttons of every state for the owner', () => {
  const buttons = (patch: Parameters<typeof input>[0]) => {
    const found = workState(input(patch))!;
    return [found.primary, ...found.secondary];
  };
  expect(buttons({ run: run('running') })).toEqual(['view_run', 'cancel']);
  expect(buttons({ reason: 'project_limit', state: 'waiting' })).toEqual([null, 'stop']);
  expect(buttons({ reason: 'usage_limit', state: 'queued' })).toEqual([null, 'stop']);
  expect(buttons({ reason: 'paused', state: 'waiting' })).toEqual([null, 'stop']);
  expect(buttons({ reason: 'held', state: 'waiting' })).toEqual([null, 'continue', 'stop']);
  expect(buttons({ reason: 'checks_pending', state: 'review', pr })).toEqual([
    null,
    'view_pr',
    'merge',
  ]);
  expect(buttons({ reason: 'merge_yours', pr })).toEqual([
    'merge',
    'view_changes',
    'continue',
    'complete',
  ]);
  expect(buttons({ reason: 'merge_yours', pr: { ...pr, mergeable: false } })[0]).toBe('open_pr');
  expect(buttons({ run: run('needs_input') })).toEqual(['answer', 'let_decide']);
  expect(buttons({ run: run('awaiting_approval') })).toEqual(['decide']);
  expect(buttons({ run: run('awaiting_approval'), approval: 'expired' })).toEqual([
    'resume_approval',
  ]);
  expect(buttons({ reason: 'open_points', pr })).toEqual(['complete', 'continue', 'merge']);
  expect(buttons({ reason: 'checks_failed', pr })).toEqual(['continue', 'complete']);
  expect(buttons({ reason: 'merged', state: 'done', role: 'done' })).toEqual([null]);
});

test('a member sees the same state with only the buttons of a member', () => {
  const member = { owner: false, develop: true, review: false, answer: false };
  const merge = workState(input({ reason: 'merge_yours', pr, rights: member }))!;
  expect(merge).toMatchObject({ id: 'merge', primary: 'open_pr', secondary: ['view_changes'] });
  const ask = workState(input({ run: run('awaiting_approval'), rights: member }))!;
  expect(ask).toMatchObject({ id: 'ask', primary: null, secondary: [] });
});

test('a pause hides neither a run, a question nor a finished pull request', () => {
  const at = (patch: Parameters<typeof input>[0]) => workState(input(patch))!.id;
  expect(at({ reason: 'paused', state: 'waiting', run: run('running') })).toBe('run');
  expect(at({ reason: 'paused', state: 'waiting', run: run('needs_input') })).toBe('ask');
  expect(at({ reason: 'merge_yours', pr })).toBe('merge');
});

test('an open pull request with pr_ready is ready to merge, not done', () => {
  expect(workState(input({ reason: 'pr_ready', state: 'done', pr }))?.id).toBe('merge');
});

test('waiting reasons of the queue win while the run is queued', () => {
  const found = workState(input({ state: 'queued', run: run('queued'), queueReason: 'busy' }));
  expect(found).toMatchObject({ id: 'wait', code: 'busy' });
});

test.each(EXIT_REASONS.filter((r) => r !== 'external_unknown'))(
  'a failed run says why (%s), never "external_unknown"',
  (exit) => {
    const found = workState(input({ reason: 'failed', run: run('failed', exit) }))!;
    expect(found).toMatchObject({ id: 'you', code: 'exit_' + exit.replaceAll('.', '_') });
    expect(WORK_CODES).toContain(found.code);
  },
);

test('a time limit and an unknown cause have their own sentences', () => {
  const at = (r: WorkStateInput['run']) => workState(input({ reason: 'failed', run: r }))!.code;
  expect(at(run('timed_out'))).toBe('exit_timed_out');
  expect(at(run('failed', 'something new'))).toBe('exit_unknown');
});

test('external_unknown only with an open call of a plugin, with its two buttons', () => {
  const failed = { reason: 'external_unknown', run: run('failed', 'runner_lost') };
  expect(workState(input(failed))?.code).toBe('exit_runner_lost');
  expect(workState(input({ ...failed, pluginPending: true }))).toMatchObject({
    code: 'external_unknown',
    primary: 'confirm_performed',
    secondary: ['confirm_not_performed'],
  });
});

test('a cancelled run is "stopped" only if the owner did it [17]', () => {
  const at = (cancelledBy: WorkStateInput['cancelledBy'], exit: string) =>
    workState(input({ reason: 'cancelled', run: run('cancelled', exit), cancelledBy }))!.code;
  expect(at('owner', 'cancelled')).toBe('stopped');
  expect(at('system', 'parked_expired')).toBe('exit_parked_expired');
  expect(at('person', 'rejected')).toBe('exit_rejected');
});

test('no order, a preview and a resting order keep the old display', () => {
  expect(workState(input({ order: null }))).toBeNull();
  expect(workState(input({ state: 'observed', reason: 'queued' }))).toBeNull();
  expect(workState(input({ state: 'revoked', reason: 'switched_off' }))).toBeNull();
});

test('a stopped order is the owner’s while the card is open [3]', () => {
  const stopped = { state: 'revoked', reason: 'revoked' };
  expect(workState(input(stopped))).toMatchObject({ id: 'you', code: 'stopped' });
  expect(workState(input({ ...stopped, role: 'done' }))).toBeNull();
});

test('a finished card that is taken out of "done" has no state of the order any more', () => {
  expect(workState(input({ reason: 'completed', state: 'done', role: 'todo' }))).toBeNull();
});

test('a sent mail can only be confirmed as performed', () => {
  const found = workState(
    input({
      reason: 'external_unknown',
      run: run('failed'),
      pluginPending: true,
      pluginFinal: true,
    }),
  )!;
  expect([found.primary, ...found.secondary]).toEqual(['confirm_performed']);
});

test('a plan step or a series never offers what the server refuses for it', () => {
  const buttons = (patch: Parameters<typeof input>[0]) => {
    const found = workState(input({ ...patch, ownRules: true }))!;
    return [found.primary, ...found.secondary];
  };
  expect(buttons({ reason: 'open_points' })).toEqual([null, 'stop']);
  expect(buttons({ reason: 'stopped', state: 'revoked' })).toEqual([null]);
  expect(buttons({ reason: 'merge_yours', pr })).toEqual(['merge', 'view_changes']);
  expect(buttons({ run: run('needs_input') })).toEqual(['answer']);
});
