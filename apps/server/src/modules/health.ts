import type { FastifyPluginAsync } from 'fastify';

const health: FastifyPluginAsync = async (app) => {
  app.get('/health', async () => {
    app.ctx.db.$client.prepare('SELECT 1').get();
    return { status: 'ok' };
  });
};

export default health;
