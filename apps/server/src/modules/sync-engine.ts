/** Background service of the generic sync (SY-3): starts the engine and wires `ctx.sync` for the routes of SY-4. */
import type { FastifyPluginAsync } from 'fastify';
import { warnLog } from '../log.ts';
import { profileForSource } from '../sync/profiles.ts';
import { SyncEngine, connectorResolverOf, setConnectorResolver } from '../sync/engine/index.ts';
import { isLinkHeld } from '../sync/git-issues-link.ts';
import { LiveSync } from '../sync/engine/live.ts';
import { backfillOrigins } from '../sync/engine/origin.ts';
import { syncNow } from '../sync/clock.ts';
import { syncRegistry } from '../sync/registry.ts';
import { buildSyncServices } from '../sync/services.ts';
import { notifierOf } from './notifications.ts';

const engines = new WeakMap<object, SyncEngine>();

/** The engine of an app (for the routes of SY-4 and for tests). */
export const syncEngineOf = (ctx: object): SyncEngine | undefined => engines.get(ctx);

const syncEngine: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const log = warnLog(app.log);
  // Looked up at use, not now: a test (or a later module) may create the registry with its own bridge limits first.
  const registry = () => syncRegistry(ctx);
  // The engine finds connectors through the registry: built-in ones and those of enabled plugins.
  setConnectorResolver(ctx, (name) => {
    const entry = registry().get(name);
    return entry ? { create: (config) => entry.create(config) } : undefined;
  });
  const engine = new SyncEngine(ctx, {
    now: () => syncNow(ctx),
    resolveConnector: connectorResolverOf(ctx),
    profileFor: profileForSource(ctx),
    isHeld: isLinkHeld(ctx),
    alert: (code) => {
      try {
        notifierOf(ctx)?.alert(code);
      } catch (error) {
        log('Sync-Alarm nicht gesendet', error);
      }
    },
    log,
  });
  engines.set(ctx, engine);
  // Immediate sync next to the schedule: watches the sources and sends local changes back.
  const live = new LiveSync(ctx, {
    engine,
    resolveConnector: connectorResolverOf(ctx),
    probeSeconds: ctx.config.syncProbeSeconds,
    now: () => syncNow(ctx),
    log,
  });
  ctx.sync ??= buildSyncServices(ctx, engine, registry, live);
  app.addHook('onReady', async () => {
    backfillOrigins(ctx);
    // Tests run on an in-memory database and drive the engine themselves.
    if (ctx.db.$client.memory) return;
    // The engine first: it closes the runs a restart left open.
    engine.start();
    live.start();
  });
  app.addHook('onClose', async () => {
    await live.stop();
    await engine.stop();
  });
};

export default syncEngine;
