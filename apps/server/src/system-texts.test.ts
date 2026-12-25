/** Runlane's own texts carry a code, so that every reader gets them in their language. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeExecutor, type FakeScript, type RunnerAgent } from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import { parseSystemText, renderSystemText, type Column } from '@runlane/shared';
import { addSystemComment } from './board/system-comments.ts';
import { exportMember, removeMember } from './privacy/members.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { checkedEvent, checkedResult } from './runs/system-texts.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let agent: RunnerAgent | null;
let columns: Column[];

beforeEach(async () => {
  box = createSandbox();
  agent = null;
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
  const created = await api('POST', '/api/projects', { slug: 'demo', name: 'Demo', locale: 'en' });
  columns = created.columns;
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  await api('PATCH', '/api/projects/demo', { defaults: { test_command: 'false' } });
});

afterEach(async () => {
  await agent?.stop();
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

const column = (name: string) => columns.find((c) => c.name === name)!.id;

async function createCard(body = 'Text') {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: column('Ready'),
    title: 'Task',
    body,
    agent_config: { executor: 'fake' },
  });
  return card as { id: string };
}

/** Words that only appear in German sentences of Runlane. */
const GERMAN = /\b(der|die|das|nicht|Lauf|und|ist|wird|wurde|Ergebnis|Tests sind|Karte)\b|[äöüß]/;

test('new projects get columns in the language of the person, German without one', async () => {
  expect(columns.map((c) => c.name)).toEqual([
    'Ideas',
    'Ready',
    'In progress',
    'Waiting for you',
    'Review',
    'Done',
  ]);
  const german = await api('POST', '/api/projects', { slug: 'alt', name: 'Alt' });
  expect(german.columns.map((c: Column) => c.name)).toContain('Wartet auf dich');
});

test('a run with an open result and red tests has no German system text in English', async () => {
  agent = await startEmbeddedRunner(app, {
    executors: [createFakeExecutor()],
    log: () => {},
    heartbeatMs: 30,
    cancelGraceMs: 500,
  });
  const script: FakeScript = {
    steps: [{ write: 'a.txt', content: 'x' }],
    outcome: { result: { summary: 'Partly finished.', open_points: ['Check the rest'] } },
  };
  const card = await createCard(`Do it.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``);
  await api('POST', `/api/cards/${card.id}/move`, { column_id: column('In progress') });
  await expect
    .poll(
      () => {
        const runs = app.ctx.repos.runs.listByCard(card.id);
        return runs.length > 0 && runs.every((r) => r.finished_at);
      },
      { timeout: 20_000, interval: 50 },
    )
    .toBe(true);

  const comments = app.ctx.repos.cardComments.listByCard(card.id);
  const own = comments.filter((c) => c.author === 'system' || c.code);
  expect(own.length).toBeGreaterThan(0);
  for (const comment of own) {
    const value = parseSystemText({ code: comment.code, params: comment.params ?? undefined });
    expect(value, comment.body).not.toBeNull();
    expect(renderSystemText('en', value!)).not.toMatch(GERMAN);
  }
  const lines: string[] = [];
  for (const run of app.ctx.repos.runs.listByCard(card.id)) {
    for (const event of app.ctx.repos.runEvents.listByRun(run.id)) {
      if (event.type !== 'log') continue;
      const value = parseSystemText({ code: event.payload.code, params: event.payload.params });
      lines.push(
        value
          ? renderSystemText('en', value)
          : String((event.payload as { message: string }).message),
      );
    }
    for (const point of run.result?.open_points ?? []) {
      const known = run.result?.system_texts?.find((t) => t.message === point);
      lines.push(known ? renderSystemText('en', parseSystemText(known)!) : point);
    }
  }
  expect(lines).toContain('The tests failed.');
  for (const line of lines) expect(line).not.toMatch(GERMAN);
});

describe('codes cannot be set from outside', () => {
  test('a posted comment loses code and parameters', async () => {
    const card = await createCard();
    await api('POST', `/api/cards/${card.id}/comments`, {
      body: 'Mine',
      code: 'run.unconfirmed',
      params: { x: 'y' },
    });
    expect(app.ctx.repos.cardComments.listByCard(card.id).at(-1)).toMatchObject({
      body: 'Mine',
      code: null,
      params: null,
    });
  });

  test('a runner only logs known log codes; everything else stays its message', () => {
    for (const code of ['card.missed_time', 'log.unknown']) {
      const checked = checkedEvent({
        type: 'log',
        payload: { level: 'info', message: 'Hallo', code, params: { a: 1 } },
      });
      expect(checked).toEqual({ type: 'log', payload: { level: 'info', message: 'Hallo' } });
    }
    expect(
      checkedEvent({ type: 'log', payload: { level: 'info', message: 'alt' } }).payload,
    ).toEqual({ level: 'info', message: 'alt' });
    expect(
      checkedResult({
        summary: 's',
        system_texts: [{ message: 'm', code: 'card.missed_time' }],
      }).system_texts ?? [],
    ).toEqual([]);
  });
});

test('parameters are redacted and follow the anonymisation of a member', async () => {
  const card = await createCard();
  const user = app.ctx.repos.users.create({
    email: 'erika@example.org',
    name: 'Erika Beispiel',
    role: 'member',
    password_hash: 'x',
  });
  addSystemComment(app.ctx, card.id, 'pr.merged', {}, {});
  addSystemComment(app.ctx, card.id, 'log.setup', { command: 'ask erika@example.org' });
  expect(exportMember(app.ctx, user.id)).not.toBeNull();
  await removeMember(app.ctx, user.id, 'anonymize');
  const stored = app.ctx.repos.cardComments.listByCard(card.id).at(-1)!;
  expect(`${stored.body} ${JSON.stringify(stored.params)}`).not.toContain('erika@example.org');
});

test('a parameter that does not fit costs the translation, not the comment', async () => {
  const card = await createCard();
  const comment = addSystemComment(app.ctx, card.id, 'run.not_completed', {
    attempt: 'not a number',
  });
  expect(comment).toMatchObject({ author: 'system', code: null, params: null });
  expect(comment.body).toContain('not a number');
});

test('no new system comment is written without a code', () => {
  const root = import.meta.dirname;
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('testing'),
  );
  const without = files.flatMap((file) => {
    const source = readFileSync(join(root, file), 'utf8');
    const calls = [
      ...source.matchAll(
        /(addComment\(|cardComments\.create\(|comments\.create\()[\s\S]{0,400}?\);/g,
      ),
    ].map((m) => m[0]);
    return calls.filter((c) => c.includes("'system'") && !/\bcode\b/.test(c)).map(() => file);
  });
  // The one exception are comments another system wrote; they are not Runlane's words.
  expect(without).toEqual([join('sync', 'engine', 'pull.ts')]);
});
