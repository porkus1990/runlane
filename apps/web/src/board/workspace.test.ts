import { expect, test } from 'vitest';
import { attention, lane, type WorkCard } from './workspace.ts';
const card: WorkCard = {
  id: 'a',
  ref: 'APP-1',
  title: 'Test',
  project_id: 'app',
  status: null,
  role: 'running',
  blocked: false,
  pending: false,
  scheduled: false,
  missingBody: false,
  missingRepo: false,
};

test('the column alone cannot imply a live run', () => {
  expect(lane(card)).toBe('open');
  expect(lane({ ...card, pending: true })).toBe('open');
  expect(lane({ ...card, scheduled: true })).toBe('open');
  expect(lane({ ...card, status: 'queued' })).toBe('running');
  for (const queueReason of ['offline', 'busy', 'paused', 'budget'] as const) {
    const queued = { ...card, status: 'queued' as const, queueReason };
    expect(attention(queued)).toBe('waiting');
    // A busy runner needs nobody; the other reasons hold the start until the owner acts.
    expect(lane(queued)).toBe(queueReason === 'busy' ? 'running' : 'attention');
    expect(attention({ ...queued, status: 'running' })).toBeNull();
  }
  expect(lane({ ...card, status: 'claimed', role: 'review' })).toBe('running');
});
test('unstarted, waiting, failed and reviewed cards stay distinct', () => {
  expect(attention({ ...card, blocked: true })).toBe('unstarted');
  expect(attention({ ...card, status: 'needs_input' })).toBe('question');
  expect(attention({ ...card, status: 'awaiting_approval' })).toBe('approval');
  expect(attention({ ...card, status: 'failed' })).toBe('failed');
  expect(attention({ ...card, role: 'review', status: 'succeeded' })).toBe('review');
  expect(lane({ ...card, role: 'done', status: 'failed' })).toBe('done');
  expect(lane({ ...card, role: 'waiting' })).toBe('open');
});
