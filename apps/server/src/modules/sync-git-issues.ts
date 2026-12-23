/**
 * Connector `git-issues` and the take-over of the old issue mirroring (SY-6, E-54).
 *
 * The connector is always registered. Which path mirrors issues depends on `RUNLANE_ISSUE_SYNC_ENGINE`, and exactly
 * one path does, per repository, in either state:
 * - on: the engine runs the `git-issues` links, the old service leaves their repositories alone. At start the old
 *   state is migrated (once, again after a stretch with the switch off), `defaults.issue_sync` of a project switches
 *   its links, deliveries of the old GitHub webhook start the links of the repository.
 * - off: the old service mirrors every repository; the engine holds the `git-issues` links it would otherwise
 *   double (they stay, paused, "waits for the switch-over").
 */
import type { FastifyPluginAsync } from 'fastify';
import { issueSyncService } from '../issues/service.ts';
import { warnLog } from '../log.ts';
import {
  applyIssueSyncMode,
  engineOwns,
  setGitIssuesProvider,
  settingsStateStore,
} from '../sync/git-issues-link.ts';
import { summarizeLinks, syncLinksViaEngine } from '../sync/git-issues-alias.ts';
import { syncEngineOf } from './sync-engine.ts';

const syncGitIssues: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const log = warnLog(app.log);
  const store = settingsStateStore(ctx);
  // Read at use: a test flips the switch on a running app.
  const on = () => ctx.config.issueSyncEngine;

  const legacy = issueSyncService(ctx);
  legacy.owns = (project, repo) => on() && engineOwns(ctx, project, repo);

  legacy.engineSync = async (filter, now) => {
    if (!on()) return { imported: 0, errors: [], truncated: [], paused_until: null };
    const engine = syncEngineOf(ctx);
    return engine
      ? syncLinksViaEngine(ctx, engine, filter, now)
      : { imported: 0, errors: [], truncated: [], paused_until: null };
  };
  legacy.engineSummary = (now) =>
    on() ? summarizeLinks(ctx, now) : { truncated: false, paused_until: null };
  legacy.onProviderFactory = (factory) =>
    setGitIssuesProvider(ctx, (_config, token) => factory(token));

  app.addHook('onReady', async () => {
    try {
      applyIssueSyncMode(ctx, { store });
    } catch (error) {
      log('Umstellung des Issue-Abgleichs fehlgeschlagen', error);
    }
  });
};

export { setGitIssuesProvider };
export default syncGitIssues;
