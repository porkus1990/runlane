/** Files of cards: upload, limits, delivery, rights, and the way into a run. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { connectWebSocket, createFakeExecutor, type RunnerAgent } from '@runlane/runner-core';
import { git } from '@runlane/runner-core/testing/git';
import type { Run, Runner } from '@runlane/shared';
import { ATTACHMENT_LIMITS, type CardAttachment } from '@runlane/shared/attachments';
import { sessionCookieName } from './auth/session.ts';
import { hashToken, randomToken } from './auth/tokens.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { saveFile } from './storage/files.ts';
import { createRunHarness, type RunHarness } from './testing/runs.ts';

let h: RunHarness;
let embedded: RunnerAgent | undefined;

beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await embedded?.stop();
  embedded = undefined;
  await h.close();
});

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('erfundenes Bild'),
]);
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

const stored = () => {
  try {
    return readdirSync(join(h.box.root, 'server', 'attachments'));
  } catch {
    return [];
  }
};

function upload(
  card: string,
  name: string,
  data: Buffer,
  {
    cookies = h.cookies,
    type = 'application/octet-stream',
    headers = {} as Record<string, string>,
  } = {},
) {
  return h.app.inject({
    method: 'POST',
    url: `/api/cards/${card}/attachments?name=${encodeURIComponent(name)}`,
    cookies,
    headers: { 'content-type': type, ...headers },
    payload: data,
  });
}

async function added(card: string, name = 'bild.png', data = PNG): Promise<CardAttachment> {
  const response = await upload(card, name, data);
  expect(response.statusCode, response.body).toBe(201);
  return response.json().attachment;
}

const list = async (card: string): Promise<CardAttachment[]> =>
  (await h.api('GET', `/api/cards/${card}/attachments`)).attachments;

const get = (id: string, cookies = h.cookies) =>
  h.app.inject({ method: 'GET', url: `/api/attachments/${id}`, cookies });
const remove = (id: string, cookies = h.cookies) =>
  h.app.inject({ method: 'DELETE', url: `/api/attachments/${id}`, cookies });

function member(role: 'viewer' | 'developer', project_id: string) {
  const { repos } = h.app.ctx;
  const user = repos.users.create({
    role: 'member',
    email: `${role}-${randomToken().slice(0, 8)}@example.org`,
    name: role,
    password_hash: 'unused',
    passkeys: [],
  });
  repos.access.members.create({ user_id: user.id, project_id, role });
  const secret = randomToken('s_');
  repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(secret),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  });
  return { [sessionCookieName(h.app.ctx)]: secret };
}

const demo = () => h.app.ctx.repos.projects.findBySlug('demo')!.id;

describe('upload', () => {
  test('stores a private file under an id, lists it and notes it in the history', async () => {
    const card = await h.card();
    const attachment = await added(card.id, '../../x.png');
    expect(attachment).toMatchObject({ filename: 'x.png', mime_type: 'image/png', size: 23 });
    expect(stored()).toEqual([attachment.id]);
    const path = join(h.box.root, 'server', 'attachments', attachment.id);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await list(card.id)).toEqual([attachment]);
    expect(h.events(card.id).at(-1)).toMatchObject({
      type: 'attachment_added',
      payload: { name: 'x.png' },
    });
  });

  test('the content decides about the type; web pages and vector images are refused', async () => {
    const card = await h.card();
    const html = Buffer.from('<!DOCTYPE html><script>alert(1)</script>');
    const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
    for (const [name, data] of [
      ['seite.png', html],
      ['seite.txt', html],
      ['bild.md', svg],
      ['bild.svg', svg],
      ['seite.html', html],
      ['bild.png.exe', PNG],
      ['ohne-endung', PNG],
      ['kein.pdf', PNG],
      ['binaer.log', Buffer.from([1, 0, 2])],
    ] as const) {
      const response = await upload(card.id, name, data);
      expect(response.statusCode, name).toBe(415);
      expect(response.json().error.code).toBe('attachments.type');
    }
    expect(stored()).toEqual([]);
    // The content of an image wins over its ending.
    expect(await added(card.id, 'foto.jpg')).toMatchObject({ mime_type: 'image/png' });
    expect(await added(card.id, 'daten.csv', Buffer.from('a;b\n'))).toMatchObject({
      mime_type: 'text/csv',
    });
  });

  test('size, emptiness, name and content type are bounded', async () => {
    const card = await h.card();
    const huge = Buffer.concat([PNG, Buffer.alloc(ATTACHMENT_LIMITS.bytes)]);
    const tooLarge = await upload(card.id, 'gross.png', huge);
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json().error.code).toBe('attachments.too_large');
    const max = Buffer.concat([PNG, Buffer.alloc(ATTACHMENT_LIMITS.bytes - PNG.length)]);
    expect((await upload(card.id, 'genau.png', max)).statusCode).toBe(201);
    expect((await upload(card.id, 'leer.txt', Buffer.alloc(0))).statusCode).toBe(400);
    expect((await upload(card.id, '...', PNG)).statusCode).toBe(400);
    for (const type of ['text/plain', 'application/json', 'multipart/form-data; boundary=x']) {
      expect((await upload(card.id, 'a.png', PNG, { type })).statusCode, type).toBe(415);
    }
    const long = await added(card.id, `${'ü'.repeat(300)}.png`);
    expect(Buffer.byteLength(long.filename)).toBeLessThanOrEqual(ATTACHMENT_LIMITS.nameBytes);
    expect(long.filename.endsWith('.png')).toBe(true);
    expect(stored()).toHaveLength(2);
  });

  test('parallel uploads cannot pass the number per card', async () => {
    const card = await h.card();
    const responses = await Promise.all(
      Array.from({ length: ATTACHMENT_LIMITS.perCard + 5 }, (_, i) =>
        upload(card.id, `${i}.png`, PNG),
      ),
    );
    const codes = responses.map((r) => r.statusCode);
    expect(codes.filter((code) => code === 201)).toHaveLength(ATTACHMENT_LIMITS.perCard);
    expect(codes.filter((code) => code === 409)).toHaveLength(5);
    expect(stored()).toHaveLength(ATTACHMENT_LIMITS.perCard);
    expect(await list(card.id)).toHaveLength(ATTACHMENT_LIMITS.perCard);
  });

  test('a foreign page cannot upload with the session', async () => {
    const card = await h.card();
    const headers = { origin: 'https://fremd.example' };
    expect((await upload(card.id, 'a.png', PNG, { headers })).statusCode).toBe(403);
    expect(stored()).toEqual([]);
  });
});

describe('delivery', () => {
  test('images inline, everything else as a download, nothing may run', async () => {
    const card = await h.card();
    const image = await get((await added(card.id)).id);
    expect(image.rawPayload).toEqual(PNG);
    expect(image.headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      'cache-control': 'private, max-age=600',
      'cross-origin-resource-policy': 'same-origin',
    });
    expect(image.headers['content-disposition']).toMatch(/^inline; /);
    const text = await added(card.id, 'Größe "1" (neu)\r\nX: y.txt', Buffer.from('hallo'));
    const response = await get(text.id);
    expect(response.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="Gr__e _1_ _neu_X_ y.txt"; filename*=UTF-8''${encodeURIComponent('Größe _1_ ').replace(/'/g, '%27')}%28neu%29X_%20y.txt`,
    );
    const pdf = await added(card.id, 'a.pdf', Buffer.from('%PDF-1.7\n'));
    expect((await get(pdf.id)).headers['content-disposition']).toMatch(/^attachment; /);
  });

  test('the changes of a run are not served as attachments', async () => {
    const card = await h.card();
    const host = h.host();
    const { run } = await h.claim(host, card.id);
    const row = saveFile(h.app.ctx, {
      run_id: run.id,
      filename: 'changes.json',
      mime_type: 'application/json',
      data: Buffer.from('{}'),
    });
    expect((await get(row.id)).statusCode).toBe(404);
    expect((await remove(row.id)).statusCode).toBe(404);
    expect((await get(row.id, member('developer', demo()))).statusCode).toBe(403);
    expect(await list(card.id)).toEqual([]);
  });

  test('rights: viewers read, developers write, other projects and strangers get nothing', async () => {
    const card = await h.card();
    const { id } = await added(card.id);
    const other = (await h.api('POST', '/api/projects', { slug: 'fremd', name: 'Fremd' })).project;
    const viewer = member('viewer', demo());
    const outsider = member('developer', other.id);
    const url = `/api/cards/${card.id}/attachments`;
    expect((await h.app.inject({ method: 'GET', url, cookies: viewer })).statusCode).toBe(200);
    expect((await get(id, viewer)).statusCode).toBe(200);
    expect((await upload(card.id, 'a.png', PNG, { cookies: viewer })).statusCode).toBe(403);
    expect((await remove(id, viewer)).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'GET', url, cookies: outsider })).statusCode).toBe(403);
    expect((await get(id, outsider)).statusCode).toBe(403);
    expect((await remove(id, outsider)).statusCode).toBe(403);
    expect((await upload(card.id, 'a.png', PNG, { cookies: outsider })).statusCode).toBe(403);
    expect((await get(id, {})).statusCode).toBe(401);
    const developer = member('developer', demo());
    expect((await upload(card.id, 'b.png', PNG, { cookies: developer })).statusCode).toBe(201);
    expect((await remove(id, developer)).statusCode).toBe(204);
    expect((await get(id)).statusCode).toBe(404);
    expect(stored()).toHaveLength(1);
    expect(h.events(card.id).at(-1)).toMatchObject({ type: 'attachment_removed' });
  });

  test('the diagnostics name the stored size per project', async () => {
    const card = await h.card();
    await added(card.id);
    await added(card.id);
    const diagnostics = await h.api('GET', '/api/diagnostics');
    expect(diagnostics.storage).toEqual([{ project: 'Demo', files: 2, bytes: 46 }]);
    const exported = await h.api('GET', '/api/diagnostics/export');
    expect(JSON.stringify(exported)).not.toContain('Demo');
  });

  test('erasing the project removes the files', async () => {
    const card = await h.card();
    await added(card.id);
    await h.api('PATCH', '/api/projects/demo', { archived: true });
    const response = await h.app.inject({
      method: 'DELETE',
      url: '/api/projects/demo',
      cookies: h.cookies,
      payload: { confirm: 'demo' },
    });
    expect(response.statusCode, response.body).toBeLessThan(300);
    expect(stored()).toEqual([]);
  });
});

/** A remote runner with a known token, holding one running run. */
async function running(cardId: string) {
  const secret = randomToken('wb_');
  const host: Runner = h.host();
  h.app.ctx.repos.apiTokens.update(host.token_id!, { hash: hashToken(secret) });
  const assignment = await h.claim(host, cardId);
  await h.running(host, assignment.run);
  return { host, secret, assignment, run: h.app.ctx.repos.runs.get(assignment.run.id)! };
}

const fetchAs = (secret: string, run: Run, id: string, epoch = run.epoch) =>
  h.app.inject({
    method: 'GET',
    url: `/api/runs/${run.id}/attachments/${id}?epoch=${epoch}`,
    headers: { authorization: `Bearer ${secret}` },
  });

describe('for the runner', () => {
  test('named in the assignment and served only to the runner of the running run', async () => {
    const card = await h.card();
    const other = await h.card({ title: 'Andere' });
    const mine = await added(card.id);
    const foreign = await added(other.id);
    const { host, secret, assignment, run } = await running(card.id);
    expect(assignment.attachments).toEqual([
      { id: mine.id, name: 'bild.png', mime_type: 'image/png', size: 23, sha256: sha(PNG) },
    ]);
    const ok = await fetchAs(secret, run, mine.id);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.rawPayload).toEqual(PNG);
    expect((await fetchAs(secret, run, foreign.id)).statusCode).toBe(404);
    expect((await fetchAs(secret, run, mine.id, run.epoch! + 1)).statusCode).toBe(403);
    const stranger = h.host();
    const strangerSecret = randomToken('wb_');
    h.app.ctx.repos.apiTokens.update(stranger.token_id!, { hash: hashToken(strangerSecret) });
    expect((await fetchAs(strangerSecret, run, mine.id)).statusCode).toBe(403);
    const elsewhere = (await h.api('POST', '/api/projects', { slug: 'x2', name: 'X' })).project;
    h.app.ctx.repos.apiTokens.update(stranger.token_id!, { project_id: elsewhere.id });
    expect((await fetchAs(strangerSecret, run, mine.id)).statusCode).toBe(403);
    // The runner token opens nothing else.
    const direct = await h.app.inject({
      method: 'GET',
      url: `/api/attachments/${mine.id}`,
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(direct.statusCode).toBe(403);
    const session = await h.app.inject({
      method: 'GET',
      url: `/api/runs/${run.id}/attachments/${mine.id}`,
      cookies: h.cookies,
    });
    expect(session.statusCode).toBe(403);
    await h.finish(host, run);
    expect((await fetchAs(secret, run, mine.id)).statusCode).toBe(403);
  });

  test('a remote runner downloads over HTTP', async () => {
    const card = await h.card();
    const { id } = await added(card.id);
    const { secret, run } = await running(card.id);
    const address = await h.app.listen({ port: 0, host: '127.0.0.1' });
    const connection = await connectWebSocket(address, secret);
    try {
      const signal = new AbortController().signal;
      expect(await connection.fetchAttachment!(run.id, id, run.epoch, signal)).toEqual(PNG);
      await expect(connection.fetchAttachment!(run.id, 'nix', run.epoch, signal)).rejects.toThrow(
        '404',
      );
    } finally {
      connection.close();
    }
  });

  test('the whole way: the fake agent reads the file, the branch does not hold it', async () => {
    const script = {
      steps: [{ read: '.runlane-attachments/bild.png' }, { write: 'neu.txt', content: 'x\n' }],
    };
    const card = await h.card({
      body: `Tu was.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    });
    await added(card.id);
    embedded = await startEmbeddedRunner(h.app, {
      executors: [createFakeExecutor()],
      log: () => {},
      heartbeatMs: 30,
    });
    await h.api('POST', `/api/cards/${card.id}/runs`);
    await vi.waitFor(() => expect(h.runsOf(card.id).at(-1)?.status).toBe('succeeded'), {
      timeout: 15_000,
      interval: 50,
    });
    const run = h.runsOf(card.id).at(-1)!;
    const events = JSON.stringify(h.app.ctx.repos.runEvents.listByRun(run.id));
    expect(events).toContain(`gelesen .runlane-attachments/bild.png: 23 Bytes, ${sha(PNG)}`);
    const tree = git(h.box.remote, 'log', '--all', '--name-only', '--format=');
    expect(tree).toContain('neu.txt');
    expect(tree).not.toContain('runlane-attachments');
    await vi.waitFor(() =>
      expect(existsSync(join(run.workdir!, '.runlane-attachments'))).toBe(false),
    );
    expect(readFileSync(join(run.workdir!, 'neu.txt'), 'utf8')).toBe('x\n');
  });

  test('after a cancel and in the follow-up run nothing of the folder stays', async () => {
    const script = {
      steps: [
        { read: '.runlane-attachments/bild.png' },
        { write: 'halb.txt', content: 'x\n' },
        { sleep_ms: 30_000 },
      ],
    };
    const card = await h.card({
      body: `Tu was.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    });
    await added(card.id);
    embedded = await startEmbeddedRunner(h.app, {
      executors: [createFakeExecutor()],
      log: () => {},
      heartbeatMs: 30,
    });
    const last = () => h.runsOf(card.id).at(-1)!;
    const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 50 });
    await h.api('POST', `/api/cards/${card.id}/runs`);
    await until(() => expect(existsSync(join(last().workdir ?? '-', 'halb.txt'))).toBe(true));
    const first = last();
    const folder = join(first.workdir!, '.runlane-attachments');
    expect(existsSync(folder)).toBe(true);
    await h.api('POST', `/api/runs/${first.id}/cancel`);
    await until(() => expect(last().status).toBe('cancelled'));
    await until(() => expect(existsSync(folder)).toBe(false));
    await h.api('POST', `/api/runs/${first.id}/retry`);
    await until(() =>
      expect(existsSync(join(last().workdir ?? '-', '.runlane-attachments'))).toBe(true),
    );
    await h.api('POST', `/api/runs/${last().id}/cancel`);
    await until(() => expect(last().status).toBe('cancelled'));
    await until(() =>
      expect(existsSync(join(last().workdir!, '.runlane-attachments'))).toBe(false),
    );
    expect(git(last().workdir!, 'log', '--all', '--name-only', '--format=')).not.toContain(
      'runlane-attachments',
    );
  });
});
