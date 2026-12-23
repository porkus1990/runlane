/**
 * Load test only (`scripts/load-test.mjs --sync`): with `RUNLANE_LOAD_FAKE_SYNC=<sources>:<boards>:<items>` the
 * in-memory fake system of `@runlane/sync-sdk` is registered as several connectors (`load-a`, `load-b`, ...), each
 * with its own system of `<boards>` boards of `<items>` invented items, so the load test can measure sync runs
 * next to board traffic. Without the variable (the normal case) this module does nothing.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  fakeConnectorFactory,
  FakeSystem,
  type Connector,
  type ConnectorFactory,
} from '@runlane/sync-sdk';
import { parse } from '../errors.ts';
import { readEnv } from '../env.ts';
import { syncRegistry } from '../sync/registry.ts';
import { registerSyncProfile } from '../sync/profiles.ts';

/** The fake counts in seconds from year 2000; the engine's `since` is real time, so changes would never be seen. */
class RealClockSystem extends FakeSystem {
  override now(): string {
    return new Date().toISOString();
  }
}

/** `3:5:1000` -> 3 sources, 5 boards each, 1000 items per board; anything else disables the module. */
export function parseLoadSpec(value: string | undefined): [number, number, number] | null {
  const match = /^(\d{1,2}):(\d{1,3}):(\d{1,5})$/.exec(value ?? '');
  if (!match) return null;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])] as [number, number, number];
  return parts.every((n) => n >= 1) ? parts : null;
}

/** Same factory under another connector name. */
function renamed(factory: ConnectorFactory, name: string): ConnectorFactory {
  return {
    configSchema: factory.configSchema,
    create(config): Connector {
      const connector = factory.create(config);
      return Object.assign(Object.create(connector) as Connector, {
        describe: () => ({ ...connector.describe(), name }),
      });
    },
  };
}

const syncLoadFake: FastifyPluginAsync = async (app) => {
  const spec = parseLoadSpec(readEnv(process.env, 'LOAD_FAKE_SYNC'));
  if (!spec) return;
  const [sources, boards, items] = spec;
  const systems: FakeSystem[] = [];
  for (let s = 0; s < sources; s += 1) {
    const name = `load-${String.fromCharCode(97 + (s % 26))}${s >= 26 ? s : ''}`;
    const system = new RealClockSystem();
    for (const id of system.seedBoards(boards)) system.seedItems(id, items);
    systems.push(system);
    syncRegistry(app.ctx).registerBuiltin(renamed(fakeConnectorFactory(system), name));
    registerSyncProfile(app.ctx, name, 'standard', {
      status_field: 'status',
      statuses: [{ external: 'open', target: { role: 'todo' } }],
      fields: [{ external: 'title', target: { field: 'title' } }],
      writable: [],
      protected: ['created_by'],
    });
  }
  // Changes `percent` percent of the items of every board from outside, so the next runs have work to do.
  const touchSchema = z.strictObject({ percent: z.number().min(0).max(100) });
  app.post('/api/test/sync-load/touch', { config: { ownerOnly: true } }, async (request) => {
    const { percent } = parse(touchSchema, request.body);
    let touched = 0;
    for (const system of systems) {
      for (const board of system.boards.values()) {
        const ids = [...board.items.keys()];
        const count = Math.floor((ids.length * percent) / 100);
        for (let i = 0; i < count; i += 1) {
          system.updateItem(board.boardId, ids[i]!, { title: `Geändert ${Date.now()} ${i}` });
          touched += 1;
        }
      }
    }
    return { touched };
  });
};

export default syncLoadFake;
