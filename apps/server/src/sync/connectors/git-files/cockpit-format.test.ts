/**
 * The path mapping of `git-files` must express the Personal Cockpit board format (plan section 1): a JSON file per
 * board with `title`, `columns[{id,title}]` and `cards[{id,column,title,...}]`. All data here is invented. The
 * profile itself is SY-8; this proves the configuration is expressive enough, through the real engine (import).
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest';
import { syncMappingSchema } from '@runlane/shared';
import { createTestApp, loginOwner } from '../../../testing/app.ts';
import { SyncEngine } from '../../engine/engine.ts';
import { createGitFilesConnector } from './connector.ts';
import { GitFilesTestSystem } from './test-system.ts';
import { gitFilesConfigSchema } from './config.ts';

const CONFIG = {
  repository: { provider: 'github', owner: 'example', name: 'boards' },
  pathPattern: 'board/projects/*.json',
  mapping: {
    boardName: 'title',
    columns: 'columns[]',
    cards: 'cards[]',
    fields: {
      title: 'title',
      status: 'column',
      priority: 'priority',
      type: 'type',
      wer: 'wer',
      evidence: 'evidence',
      source: 'source',
    },
  },
  protected: ['wer'],
  writeMode: 'pull_request',
};

const BOARD = {
  title: 'Demo garden',
  columns: [
    { id: 'todo', title: 'To do' },
    { id: 'doing', title: 'In progress' },
    { id: 'done', title: 'Done' },
  ],
  cards: [
    {
      id: 'g1',
      column: 'todo',
      title: 'Water the plants',
      priority: 'hoch',
      type: 'task',
      wer: 'Claude',
      evidence: 'note 1',
      source: 'demo',
      updated: '2026-12-01',
    },
    {
      id: 'g2',
      column: 'done',
      title: 'Buy seeds',
      priority: 'niedrig',
      type: 'task',
      wer: 'Alex',
      updated: '2026-12-02',
    },
  ],
};

const systems: GitFilesTestSystem[] = [];
afterAll(() => systems.forEach((s) => s.dispose()));

let app: FastifyInstance;
let cookies: Record<string, string>;
beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
});
afterEach(async () => {
  await app.close();
});

describe('Cockpit board format through the engine', () => {
  test('imports cards and columns, never pushes, never writes `wer`', async () => {
    const system = new GitFilesTestSystem(gitFilesConfigSchema.parse(CONFIG));
    systems.push(system);
    system.writeFile('board/projects/demo-garden.json', `${JSON.stringify(BOARD, null, 2)}\n`);
    const head = system.remoteHead();
    let pushes = 0;
    const engine = new SyncEngine(app.ctx, {
      resolveConnector: (name) =>
        name === 'git-files'
          ? {
              create: (config) =>
                createGitFilesConnector(
                  {
                    remote: (c, cr) => {
                      const remote = system.remoteFactory(c, cr);
                      const push = remote.push.bind(remote);
                      remote.push = (...args) => {
                        pushes += 1;
                        return push(...args);
                      };
                      return remote;
                    },
                  },
                  config,
                ),
            }
          : undefined,
      contextFor: (_s, signal) => ({
        fetch,
        credentials: { token: 'test-token-value-1234' },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        now: () => new Date(),
        signal,
      }),
      alert: () => {},
    });
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'garden', name: 'garden' },
    });
    const projectId = created.json().project.id as string;
    const source = app.ctx.repos.syncSources.create({
      connector: 'git-files',
      name: 'boards',
      config: CONFIG,
      schedule: null,
    });
    const board = app.ctx.repos.syncBoards.upsertDiscovered(
      source.id,
      { external_board_id: 'board/projects/demo-garden.json', name: 'Demo garden' },
      new Date().toISOString(),
      'linked',
    ).row;
    const link = app.ctx.repos.syncLinks.create({
      source_id: source.id,
      board_id: board.id,
      project_id: projectId,
      direction: 'import',
      conflict_rule: 'manual',
      mapping: syncMappingSchema.parse({
        status_field: 'status',
        statuses: [
          { external: 'todo', target: { role: 'todo' } },
          { external: 'doing', target: { role: 'running' } },
          { external: 'done', target: { role: 'done' } },
        ],
        fields: [
          { external: 'title', target: { field: 'title' } },
          { external: 'priority', target: { field: 'priority' } },
          { external: 'wer', target: { custom: 'wer' } },
        ],
        protected: ['wer'],
      }),
    });
    const outcome = await engine.runLink(link.id);
    expect(outcome.status).not.toBe('busy');
    const cards = app.ctx.repos.cards
      .search({ project_id: projectId })
      .sort((a, b) => a.number - b.number);
    expect(cards.map((c) => c.title)).toEqual(['Water the plants', 'Buy seeds']);
    expect(cards[0]?.priority).toBe('hoch');
    expect(pushes).toBe(0);
    expect(system.remoteHead()).toBe(head);
    await engine.idle();
  });
});
