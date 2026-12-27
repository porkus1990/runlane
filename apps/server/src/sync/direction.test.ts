/** A link nobody chose a direction for goes both ways where the connector can write and the mapping allows it. */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp, loginOwner } from '../testing/app.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;

beforeAll(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
});
afterAll(() => app.close());

async function post(url: string, payload: object) {
  const response = await app.inject({ method: 'POST', url, cookies, payload });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}

describe('default direction of a new link', () => {
  test.each([
    ['writable fields', ['title'], 'two_way'],
    ['nothing writable', [], 'import'],
  ] as const)('%s', async (name, writable, direction) => {
    const slug = direction.replace('_', '-');
    const { project } = await post('/api/projects', { slug, name });
    const source = app.ctx.repos.syncSources.create({
      connector: 'git-files',
      name,
      config: { repository: { provider: 'github', owner: 'example', name: 'boards' } },
    });
    const board = app.ctx.repos.syncBoards.upsertDiscovered(
      source.id,
      { external_board_id: 'board.json', name: 'board' },
      new Date().toISOString(),
      'proposed',
    ).row;
    const { link } = await post(`/api/projects/${project.id}/sync-links`, {
      board_id: board.id,
      mapping: {
        status_field: 'status',
        statuses: [],
        fields: [{ external: 'title', target: { field: 'title' } }],
        writable,
      },
    });
    expect(link.direction).toBe(direction);
  });
});
