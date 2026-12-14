/**
 * Every other `.ts` file in this folder is a Fastify plugin (default export) and is registered
 * automatically: routes, and background services through `onReady`/`onClose` hooks. Adding a
 * feature means adding a file here; no list has to be edited.
 */
import { readdirSync } from 'node:fs';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';

export async function registerModules(app: FastifyInstance): Promise<void> {
  const files = readdirSync(new URL('.', import.meta.url))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== 'index.ts')
    .sort();
  for (const file of files) {
    const module = (await import(new URL(file, import.meta.url).href)) as {
      default?: FastifyPluginAsync;
    };
    if (typeof module.default !== 'function') {
      throw new Error(`Module ${file} has no default export`);
    }
    await app.register(module.default);
  }
}
