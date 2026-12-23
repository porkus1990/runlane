import { expect, test } from 'vitest';
import type { WorkCard } from '../../board/workspace.ts';
import { needsYou, splitWork } from './inbox.ts';

const base: WorkCard = {
  id: '1',
  project_id: 'p',
  title: 'Probe',
  ref: 'DEMO-1',
  status: null,
  role: 'custom',
  pending: false,
  scheduled: false,
  blocked: false,
  missingBody: false,
  missingRepo: false,
};
const card = (patch: Partial<WorkCard>, id = '1'): WorkCard => ({ ...base, id, ...patch });

test('only decisions count: questions, approvals, failures, blocked starts and reviews', () => {
  expect(needsYou(card({ status: 'needs_input' }))).toBe('question');
  expect(needsYou(card({ status: 'awaiting_approval' }))).toBe('approval');
  expect(needsYou(card({ status: 'failed' }))).toBe('failed');
  expect(needsYou(card({ blocked: true }))).toBe('unstarted');
  expect(needsYou(card({ role: 'review', status: 'succeeded' }))).toBe('review');
  expect(needsYou(card({ status: 'queued', queueReason: 'budget' }))).toBe('startBlocked');
  expect(needsYou(card({ status: 'queued', queueReason: 'offline' }))).toBe('startBlocked');
});

test('cards that merely sit in a waiting or blocked column ask for nothing', () => {
  expect(needsYou(card({ role: 'waiting' }))).toBeNull();
  expect(needsYou(card({ role: 'blocked' }))).toBeNull();
  expect(needsYou(card({ status: 'queued', queueReason: 'busy' }))).toBeNull();
});

const rows = [
  card({ role: 'waiting' }, 'a'),
  card({ role: 'blocked' }, 'b'),
  card({ status: 'needs_input', role: 'waiting' }, 'c'),
  card({ status: 'running' }, 'd'),
];

test('a server without the separate list still works: waiting cards are sorted out locally', () => {
  const work = splitWork(rows);
  expect(work.count).toBe(1);
  expect(work.waiting.map((c) => c.id)).toEqual(['a', 'b']);
  expect(work.waitingCount).toBe(2);
});

test('the separate list of the server wins and never counts', () => {
  const imported = card({ role: 'waiting' }, 'z');
  const work = splitWork(rows.slice(2), [imported], 7);
  expect(work.count).toBe(1);
  expect(work.waiting).toEqual([imported]);
  expect(work.waitingCount).toBe(7);
  expect(work.byId.get('d')?.status).toBe('running');
});

test('the classification of the server is followed where it sends one', () => {
  const marked = { ...card({ status: 'needs_input' }), attention_kind: 'waiting' as const };
  expect(needsYou(marked)).toBeNull();
  const kind = (attention_kind: WorkCard['attention_kind'], patch: Partial<WorkCard> = {}) =>
    needsYou({ ...card(patch), attention_kind });
  expect(kind('delivery')).toBe('gmailDelivery');
  expect(kind('start', { status: 'queued', queueReason: 'paused' })).toBe('startBlocked');
  expect(kind('start', { blocked: true })).toBe('unstarted');
});
