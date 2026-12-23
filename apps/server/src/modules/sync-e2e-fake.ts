/**
 * Test only: with `RUNLANE_E2E_FAKE_SYNC=1` (set by `playwright.config.ts`) the in-memory fake system of
 * `@runlane/sync-sdk` is registered as connector `fake` with three invented boards, so the browser tests can
 * drive the whole sync surface without a real external system. Without the variable this module does nothing.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { fakeConnectorFactory, FakeSystem } from '@runlane/sync-sdk';
import { AppError, parse } from '../errors.ts';
import { readEnv } from '../env.ts';
import { syncRegistry } from '../sync/registry.ts';
import { registerSyncProfile } from '../sync/profiles.ts';

const BOARDS = [
  { name: 'Fake Alpha', items: ['Alpha eins', 'Alpha zwei'] },
  { name: 'Fake Beta', items: ['Beta eins'] },
  { name: 'Fake Gamma', items: ['Gamma eins', 'Gamma zwei', 'Gamma drei'] },
];

/** The fake counts in seconds from year 2000; the engine's `since` is real time, so changes would never be seen. */
class RealClockSystem extends FakeSystem {
  override now(): string {
    return new Date().toISOString();
  }
}

const syncE2eFake: FastifyPluginAsync = async (app) => {
  if (readEnv(process.env, 'E2E_FAKE_SYNC') !== '1') return;
  const system = new RealClockSystem();
  const ids = system.seedBoards(BOARDS.length);
  ids.forEach((id, index) => {
    const board = system.mustBoard(id);
    board.name = BOARDS[index]!.name;
    for (const title of BOARDS[index]!.items) system.createItem(board, { title, status: 'open' });
  });
  // Test helper (only registered here): change an item of the fake system from outside, found by board name and
  // current title, to provoke a conflict in the browser tests. Owner only, never part of the OpenAPI contract.
  const changeSchema = z.strictObject({
    board: z.string().min(1).max(100),
    title: z.string().min(1).max(300),
    fields: z.record(z.string().max(100), z.string().max(2000)),
  });
  app.post('/api/test/sync-fake/change', { config: { ownerOnly: true } }, async (request) => {
    const input = parse(changeSchema, request.body);
    const board = [...system.boards.values()].find((b) => b.name === input.board);
    const item = board && [...board.items.values()].find((i) => i.fields['title'] === input.title);
    if (!board || !item) throw new AppError(404, 'common.not_found', 'Nicht gefunden.');
    system.updateItem(board.boardId, item.externalId, input.fields);
    return { ok: true };
  });
  syncRegistry(app.ctx).registerBuiltin(fakeConnectorFactory(system));
  registerSyncProfile(app.ctx, 'fake', 'standard', {
    status_field: 'status',
    statuses: [{ external: 'open', target: { role: 'todo' } }],
    fields: [{ external: 'title', target: { field: 'title' } }],
    writable: [],
    protected: ['created_by'],
  });
};

export default syncE2eFake;
