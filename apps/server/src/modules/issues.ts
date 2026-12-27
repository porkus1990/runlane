/** Issue mirroring (PLAN 10.3): polling, the GitHub webhook and "sync now". */
import { warnLog } from '../log.ts';
import type { FastifyPluginAsync } from 'fastify';
import { findProject } from '../board/common.ts';
import { gitService } from '../git/service.ts';
import { issueSyncService, type SyncFilter } from '../issues/service.ts';
import { isGithubApp } from '../git/github-app.ts';

export const ISSUE_POLL_MS = 5 * 60_000;

const issues: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = issueSyncService(ctx);
  service.log = warnLog(app.log);
  const sync = (filter: SyncFilter = {}) =>
    void service.sync(filter).catch((error: Error) => {
      app.log.warn({ err: error }, 'Issue-Abgleich fehlgeschlagen');
    });
  gitService(ctx).onIssueEvent = (repo) => sync({ repo });

  // Deprecated (SY-6): the generic sync (`/api/projects/:id/sync-links/:link/run`) replaces it. With the engine
  // (the default) the service runs the project's `git-issues` links and answers in the old form.
  app.post<{ Params: { id: string } }>('/api/projects/:id/issues/sync', async (request, reply) => {
    const project = findProject(ctx, request.params.id);
    reply.header('Deprecation', 'true');
    reply.header('Link', `</api/v1/projects/${project.id}/sync-links>; rel="successor-version"`);
    return service.sync({ projectId: project.id });
  });

  let timer: NodeJS.Timeout | undefined;
  let unsubscribe = () => {};
  app.addHook('onReady', async () => {
    // Switching the mode or linking a repository takes effect at once.
    unsubscribe = ctx.events.subscribe({
      close: () => {},
      send: (event) => {
        const { project_id: projectId } = event;
        if (event.type !== 'project.updated' || !projectId) return;
        queueMicrotask(() => sync({ projectId }));
      },
    });
    // With the engine its own schedule polls (every five minutes per source); only repositories of a GitHub App,
    // which the engine cannot read, stay with this timer.
    timer = setInterval(() => {
      if (!ctx.config.issueSyncEngine) return sync();
      if (ctx.repos.connections.list().some((c) => isGithubApp(ctx, c.id)))
        sync({ legacyOnly: true });
    }, ISSUE_POLL_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    service.close();
    unsubscribe();
  });
};

export default issues;
