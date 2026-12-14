import type { FastifyPluginAsync } from 'fastify';

const auditLog: FastifyPluginAsync = async (app) => {
  // Who logged in and used which secret: only for the browser session.
  app.get('/api/audit-log', { config: { sessionOnly: true } }, async () => ({
    entries: app.ctx.repos.auditLog.listRecent(100),
  }));
};

export default auditLog;
