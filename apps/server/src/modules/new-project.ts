/** Defaults of "new project" cards and the continuation of creations after a restart (AP 4.3). */
import type { FastifyPluginAsync } from 'fastify';
import { actorOf } from '../auth/guard.ts';
import { parse } from '../errors.ts';
import { defaultsSchema, DEFAULTS_KEY, newProjectDefaults } from '../new-project/fields.ts';
import { runService } from '../runs/service.ts';

const newProject: FastifyPluginAsync = async (app) => {
  const { ctx } = app;

  app.addHook('onReady', async () => runService(ctx).resumeNewProjects());

  app.get('/api/new-project-settings', async () => newProjectDefaults(ctx));

  app.put('/api/new-project-settings', { config: { sessionOnly: true } }, async (request) => {
    const defaults = parse(defaultsSchema, request.body);
    ctx.repos.settings.setValue(DEFAULTS_KEY, defaults);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'new_project.settings_updated',
      target: null,
      details: defaults,
    });
    return defaults;
  });
};

export default newProject;
