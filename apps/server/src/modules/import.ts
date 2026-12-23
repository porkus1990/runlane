/** API of the import assistant (PLAN 10.1) and its place between the runners and the run service. */
import { warnLog } from '../log.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { idSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { parse } from '../errors.ts';
import {
  agentSchema,
  applySchema,
  groupsSchema,
  importService,
  repoInputSchema,
  type ImportService,
} from '../import/service.ts';
import type { Dispatcher } from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';

/** Reports of analyses go to the import, everything else to the run service. */
function withImports(imports: ImportService, runs: Dispatcher): Dispatcher {
  return {
    claim: async (runner) => imports.claim(runner) ?? runs.claim(runner),
    workspace: async (runnerId, message) => {
      if (!imports.owns(message.run_id)) await runs.workspace(runnerId, message);
    },
    event: async (runnerId, message) => {
      if (imports.owns(message.run_id)) imports.event(runnerId, message);
      else await runs.event(runnerId, message);
    },
    artifact: async (runnerId, message) => {
      if (!imports.owns(message.run_id)) await runs.artifact(runnerId, message);
    },
    finished: async (runnerId, message) => {
      if (imports.owns(message.run_id)) imports.finished(runnerId, message);
      else await runs.finished(runnerId, message);
    },
    reconcile: async (runnerId, running) => {
      const own = running.filter((id) => imports.owns(id));
      const rest = running.filter((id) => !own.includes(id));
      const { cancel } = await runs.reconcile(runnerId, rest);
      return { cancel: [...cancel, ...imports.reconcile(runnerId, own).cancel] };
    },
    runnerSilent: async (runnerId) => {
      imports.runnerLost(runnerId);
      await (runs.runnerSilent ? runs.runnerSilent(runnerId) : runs.runnerLost(runnerId));
    },
    runnerLost: async (runnerId) => {
      imports.runnerLost(runnerId);
      await runs.runnerLost(runnerId);
    },
  };
}

const connectionQuery = z.object({ connection_id: idSchema });
const resolveSchema = z.object({ connection_id: idSchema, text: z.string().max(20_000) });
const scanSchema = z.object({ runner_id: idSchema });
const createSchema = z.object({ repos: z.array(repoInputSchema).min(1).max(100) });

type Id = { Params: { id: string } };

const imports: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = importService(ctx);
  service.log = warnLog(app.log);
  runnerHub(ctx).wrapDispatcher((runs) => withImports(service, runs));

  app.get('/api/import/repos', async (request) => {
    const { connection_id } = parse(connectionQuery, request.query);
    return { repos: await service.listRepos(connection_id, actorOf(request)) };
  });

  app.post('/api/import/resolve', async (request) => {
    const { connection_id, text } = parse(resolveSchema, request.body);
    return service.resolve(connection_id, text, actorOf(request));
  });

  app.post('/api/import/scan', async (request) =>
    service.scan(parse(scanSchema, request.body).runner_id),
  );

  app.get('/api/imports', async () => ({ imports: service.list() }));

  app.post('/api/imports', async (request, reply) => {
    const { repos } = parse(createSchema, request.body);
    return reply.status(201).send({ import: service.create(repos) });
  });

  app.get<Id>('/api/imports/:id', async (request) => ({
    import: service.view(request.params.id),
  }));

  app.patch<Id>('/api/imports/:id', async (request) => ({
    import: service.regroup(request.params.id, parse(groupsSchema, request.body)),
  }));

  app.post<Id>('/api/imports/:id/suggest-groups', async (request) => ({
    import: service.suggestGroups(request.params.id, parse(agentSchema, request.body)),
  }));

  app.post<Id>('/api/imports/:id/analyze', async (request) => {
    const agent = parse(agentSchema, request.body);
    return { import: await service.analyze(request.params.id, agent, actorOf(request)) };
  });

  // Creating projects with rules and commands is for the logged-in owner.
  app.post<Id>('/api/imports/:id/apply', { config: { sessionOnly: true } }, async (request) => ({
    import: service.apply(request.params.id, parse(applySchema, request.body), actorOf(request)),
  }));

  app.delete<Id>('/api/imports/:id', async (request, reply) => {
    service.discard(request.params.id);
    return reply.status(204).send();
  });
};

export default imports;
