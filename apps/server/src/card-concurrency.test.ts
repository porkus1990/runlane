/** `PATCH /api/cards/:id` with `expected`: nobody's change is overwritten silently. */
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { updateCard } from './board/cards.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
});
afterEach(() => app.close());

async function call(method: InjectOptions['method'], url: string, payload?: object) {
  const response = await app.inject({
    method: method!,
    url,
    cookies,
    ...(payload ? { payload } : {}),
  });
  return { status: response.statusCode, body: response.body ? response.json() : null };
}

async function seed() {
  const project = await call('POST', '/api/projects', { slug: 'demo', name: 'demo' });
  const { body } = await call('POST', '/api/projects/demo/cards', {
    column_id: project.body.columns[0].id,
    title: 'Titel',
    body: 'Text',
  });
  return body.card as { id: string; updated_at: string };
}

const patch = (id: string, payload: object) => call('PATCH', `/api/cards/${id}`, payload);
const stored = async (id: string) => (await call('GET', `/api/cards/${id}`)).body.card;

describe('concurrent changes of a card', () => {
  test('the same field changed meanwhile is refused with the current card', async () => {
    const card = await seed();
    // An agent or the sync writes without knowing about anyone's draft.
    updateCard(app.ctx, card.id, { body: 'Vom Agenten' }, 'system');

    const { status, body } = await patch(card.id, {
      body: 'Mein Text',
      expected: { updated_at: card.updated_at, body: 'Text' },
    });
    expect(status).toBe(409);
    expect(body.error.code).toBe('board.card_changed');
    expect(body.error.details.fields).toEqual(['body']);
    expect(body.error.details.card.body).toBe('Vom Agenten');
    expect((await stored(card.id)).body).toBe('Vom Agenten');
  });

  test('nothing of a refused patch is stored', async () => {
    const card = await seed();
    await patch(card.id, { body: 'Zuerst' });
    const { status } = await patch(card.id, {
      title: 'Neuer Titel',
      body: 'Danach',
      expected: { title: 'Titel', body: 'Text' },
    });
    expect(status).toBe(409);
    expect(await stored(card.id)).toMatchObject({ title: 'Titel', body: 'Zuerst' });
  });

  test('different fields go through without a question', async () => {
    const card = await seed();
    await patch(card.id, { body: 'Anderer Text' });
    const { status } = await patch(card.id, {
      title: 'Neuer Titel',
      expected: { updated_at: card.updated_at, title: 'Titel' },
    });
    expect(status).toBe(200);
    expect(await stored(card.id)).toMatchObject({ title: 'Neuer Titel', body: 'Anderer Text' });
  });

  test('a version alone refuses any changed field, the current one passes', async () => {
    const card = await seed();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const first = await patch(card.id, { body: 'a', expected: { updated_at: card.updated_at } });
    expect(first.status).toBe(200);
    const stale = await patch(card.id, { title: 'b', expected: { updated_at: card.updated_at } });
    expect(stale.status).toBe(409);
    const fresh = await patch(card.id, {
      title: 'b',
      expected: { updated_at: first.body.card.updated_at },
    });
    expect(fresh.status).toBe(200);
  });

  test('a stale value is refused even with a fresh version; the same value is fine', async () => {
    const card = await seed();
    const first = await patch(card.id, { body: 'Zuerst' });
    const expected = { updated_at: first.body.card.updated_at, body: 'Text' };
    expect((await patch(card.id, { body: 'Danach', expected })).status).toBe(409);
    expect((await patch(card.id, { body: 'Zuerst', expected })).status).toBe(200);
  });

  test('older clients without a version keep working; unknown keys are rejected', async () => {
    const card = await seed();
    await patch(card.id, { body: 'Zuerst' });
    expect((await patch(card.id, { body: 'Ohne Version' })).status).toBe(200);
    expect((await patch(card.id, { body: 'x', expected: { secret: 1 } })).status).toBe(400);
  });
});
