/** Plugin management and UI files (PLAN 9.1, 9.3). Only for a logged-in browser. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { frameDocument } from '@runlane/plugin-sdk';
import { PLUGIN_SOURCES } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { notFound, parse } from '../errors.ts';
import { pluginService } from '../plugins/runtime.ts';
import {
  readSourcePolicy,
  sourcePolicySchema,
  writeSourcePolicy,
} from '../plugins/source-policy.ts';

// A plugin is code that runs on this machine: no API token may install one.
const config = { ownerOnly: true };

const origin = z.object({
  source: z.enum(PLUGIN_SOURCES),
  location: z.string().trim().min(1).max(2000),
});
const confirmation = z.object({
  digest: z.string(),
  permissions: z.array(z.string()),
  /** Checksum of the code the dialog showed; optional for older clients. */
  code_digest: z.string().optional(),
});

type ById = { Params: { id: string } };

const plugins: FastifyPluginAsync = async (app) => {
  const service = pluginService(app.ctx);

  app.get('/api/plugins', { config: { sessionOnly: true } }, async () => ({
    plugins: service.list(),
  }));

  /** The owner's list of allowed plugin sources; `policy: null` means every source is allowed. */
  app.get('/api/plugins/sources', { config }, async () => ({
    policy: readSourcePolicy(app.ctx),
  }));

  app.put('/api/plugins/sources', { config }, async (request) => {
    const { policy } = parse(z.object({ policy: sourcePolicySchema.nullable() }), request.body);
    writeSourcePolicy(app.ctx, policy);
    app.ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'plugin.sources_changed',
      target: 'plugins',
      details: policy ?? { unrestricted: true },
    });
    return { policy: readSourcePolicy(app.ctx) };
  });

  app.post('/api/plugins/preview', { config }, async (request) => {
    const { source, location } = parse(origin, request.body);
    return { plugin: await service.preview(source, location) };
  });

  app.post('/api/plugins', { config }, async (request, reply) => {
    const { source, location } = parse(origin, request.body);
    const plugin = await service.install(source, location, actorOf(request));
    return reply.status(201).send({ plugin });
  });

  app.post<ById>('/api/plugins/:id/enable', { config }, async (request) => ({
    plugin: service.enable(request.params.id, parse(confirmation, request.body), actorOf(request)),
  }));

  app.post<ById>('/api/plugins/:id/disable', { config }, async (request) => ({
    plugin: service.disable(request.params.id, actorOf(request)),
  }));

  app.delete<ById>('/api/plugins/:id', { config }, async (request, reply) => {
    service.remove(request.params.id, actorOf(request));
    return reply.status(204).send();
  });

  /** The document for the sandboxed frame of UI entry `index`. */
  app.get<{ Params: { id: string; index: string } }>(
    '/api/plugins/:id/ui/:index',
    { config: { sessionOnly: true } },
    async (request, reply) => {
      const active = service.active(request.params.id);
      const entry = active?.manifest.ui[Number(request.params.index)];
      if (!active || !entry) throw notFound();
      // `active` has checked that the entry lies inside the plugin folder.
      const html = frameDocument(readFileSync(join(active.dir, entry.entry), 'utf8'));
      reply.header('Cache-Control', 'no-store').header('Vary', 'Sec-Fetch-Dest');
      if (request.headers['sec-fetch-dest'] === 'iframe') {
        // Unlike srcdoc this document has its own policy. Keep it opaque even if embedded elsewhere.
        return reply
          .type('text/html')
          .header('X-Frame-Options', 'SAMEORIGIN')
          .header(
            'Content-Security-Policy',
            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
          )
          .send(html);
      }
      return { html };
    },
  );
};

export default plugins;
