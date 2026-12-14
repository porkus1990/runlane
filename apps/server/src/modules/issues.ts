/** Issue mirroring (PLAN 10.3): polling, the GitHub webhook and "sync now". */
import type { FastifyPluginAsync } from 'fastify';
import { findProject } from '../board/common.ts';
import { gitService } from '../git/service.ts';
import { issueSyncService, type SyncFilter } from '../issues/service.ts';

export const ISSUE_POLL_MS = 5 * 60_000;

const issues: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = issueSyncService(ctx);
  service.log = (message) => app.log.warn(message);
  const sync = (filter: SyncFilter = {}) =>
    void service.sync(filter).catch((error: Error) => {
      app.log.warn(`Issue-Abgleich fehlgeschlagen: ${ctx.redactor.redact(error.message)}`);
    });
  gitService(ctx).onIssueEvent = (repo) => sync({ repo });

  app.post<{ Params: { id: string } }>('/api/projects/:id/issues/sync', async (request) =>
    service.sync({ projectId: findProject(ctx, request.params.id).id }),
  );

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
    timer = setInterval(() => sync(), ISSUE_POLL_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    unsubscribe();
  });
};

export default issues;
