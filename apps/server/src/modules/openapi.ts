import type { FastifyPluginAsync } from 'fastify';
import { buildOpenApi } from '../openapi/build.ts';
import { VERSION } from '../version.ts';

// Any logged-in account may read the contract; it contains no data, only the shape of the API.
const openapi: FastifyPluginAsync = async (app) => {
  let cached: unknown;
  app.get('/api/openapi.json', async () => {
    cached ??= buildOpenApi(app.routeTable, VERSION).document;
    return cached;
  });
};

export default openapi;
