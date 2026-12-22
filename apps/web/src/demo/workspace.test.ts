import { expect, test } from 'vitest';
import { createPracticeWorkspace } from './workspace.ts';

test('sample projects, tasks and connections are scoped to one workspace', () => {
  const request = createPracticeWorkspace();
  expect(request('/projects', 'POST', { slug: 'map', name: 'Map' })).toMatchObject({
    project: { slug: 'map' },
  });
  expect(
    request('/projects/map/cards', 'POST', { title: 'Add map', column_id: 'backlog' }),
  ).toMatchObject({ card: { ref: 'MAP-125' } });
  expect(request('/cards?q=map', 'GET')).toMatchObject({ cards: [{ title: 'Add map' }] });
  expect(request('/practice/github/toggle', 'POST')).toEqual({ linked: false });
  expect(
    request('/projects/0/repos', 'POST', { provider: 'github', name: 'fahrplan-web' }),
  ).toBeUndefined();
  expect(request('/connections', 'POST', { token: 'sample' })).toBeUndefined();
  expect(request('/practice/unknown/toggle', 'POST')).toBeUndefined();
  expect(request('/auth/logout', 'POST')).toBeUndefined();
  const fresh = createPracticeWorkspace();
  expect(fresh('/projects/map/board', 'GET')).toBeUndefined();
  expect(fresh('/cards?q=map', 'GET')).toEqual({ cards: [] });
  expect(fresh('/practice/github/toggle', 'POST')).toEqual({ linked: false });
});

test('blocked start requires description, repository, runner and active automation', () => {
  const request = createPracticeWorkspace();
  const start = () => request('/cards/FAH-24/runs', 'POST');
  expect(start()).toBeUndefined();
  request('/cards/FAH-24', 'PATCH', { body: 'Explain search' });
  expect(start()).toBeUndefined();
  request('/projects/0/repos', 'POST', { provider: 'github', name: 'fahrplan-web' });
  expect(start()).toBeUndefined();
  request('/cards/FAH-24/agent-config', 'PATCH', { runner_selector: { runner_id: 'runner' } });
  expect(request('/projects/0/repos/fahrplan', 'DELETE')).toBeNull();
  expect(start()).toBeUndefined();
  request('/projects/0/repos', 'POST', { provider: 'github', name: 'fahrplan-web' });
  request('/automation', 'PATCH', { paused: true });
  expect(start()).toBeUndefined();
  request('/automation', 'PATCH', { paused: false });
  expect(start()).toMatchObject({ run: { status: 'queued' } });
  expect(start()).toBeUndefined();
  expect(request('/cards/FAH-24', 'GET')).toMatchObject({
    card: { blocked: false, status: 'running' },
  });
});

test('a reply resumes the right task once, with a nonempty answer', () => {
  const request = createPracticeWorkspace();
  const reply = (text: string) => request('/runs/question/input', 'POST', { text });
  expect(reply('  ')).toBeUndefined();
  expect(reply('Ja')).toMatchObject({ run: { status: 'succeeded' } });
  expect(reply('Nein')).toBeUndefined();
  expect(request('/cards/STU-18', 'GET')).toMatchObject({
    card: { status: 'preparing' },
    comments: [{ kind: 'question' }, { body: 'Ja' }],
  });
  expect(request('/runs/question/task', 'GET')).toBe('/tasks/studio/STU-18');
});

test('acceptance is bound to the reviewed revision, base, checks and URL', () => {
  const request = createPracticeWorkspace();
  const path = '/cards/RAD-42/pull-request/';
  const review = request(path + 'review', 'GET') as Record<string, unknown>;
  for (const key of ['sha', 'url', 'checks', 'base']) {
    expect(request(path + 'accept', 'POST', { ...review, [key]: 'changed' })).toBeUndefined();
  }
  expect(request(path + 'accept', 'POST', review)).toMatchObject({
    card: { accepted: true, role: 'done' },
  });
  expect(request('/runs/review/rework', 'POST', { feedback: 'too late' })).toBeUndefined();
});

test('rework requires feedback and makes the old revision unavailable for acceptance', () => {
  const request = createPracticeWorkspace();
  const path = '/cards/RAD-42/pull-request/';
  const review = request(path + 'review', 'GET');
  expect(request('/runs/review/rework', 'POST', { feedback: ' ' })).toBeUndefined();
  expect(request('/runs/review/rework', 'POST', { feedback: 'Check mobile' })).toMatchObject({
    run: { status: 'queued' },
  });
  expect(request(path + 'accept', 'POST', review)).toBeUndefined();
  expect(request('/cards/RAD-42', 'GET')).toMatchObject({ comments: [{ body: 'Check mobile' }] });
});
