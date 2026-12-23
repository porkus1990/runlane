import type { FastifyPluginAsync } from 'fastify';
import { compareVersions, httpsAddress, readFeed, selectRelease } from '../updates/feed.ts';
import { readEnv } from '../env.ts';
import { VERSION } from '../version.ts';

const DAY = 24 * 60 * 60 * 1000;

const updates: FastifyPluginAsync = async (app) => {
  const configured = readEnv(process.env, 'UPDATE_CHANNEL');
  const channel = configured === 'stable' || configured === 'alpha' ? configured : 'off';
  const source = httpsAddress(readEnv(process.env, 'UPDATE_SOURCE') ?? '');
  let state: 'disabled' | 'unconfigured' | 'current' | 'available' | 'unknown' | 'failed' =
    channel === 'off' ? 'disabled' : source ? 'unknown' : 'unconfigured';
  let latest: string | null = null;
  let notes: string | null = null;
  let checkedAt: string | null = null;
  let lastSuccessAt: string | null = null;
  let running: Promise<void> | undefined;
  const snapshot = () => ({
    installed: VERSION,
    channel,
    state,
    latest,
    notes,
    checkedAt,
    lastSuccessAt,
  });
  const check = () => {
    if (channel === 'off' || !source) return Promise.resolve();
    running ??= readFeed(app.ctx.fetcher, source)
      .then((feed) => {
        const release = selectRelease(feed, channel);
        const delta = release ? compareVersions(release.version, VERSION) : null;
        state = delta === null ? 'unknown' : delta > 0 ? 'available' : 'current';
        latest = release?.version ?? null;
        notes = release?.notes ?? null;
        lastSuccessAt = new Date().toISOString();
      })
      .catch(() => {
        state = 'failed';
      })
      .finally(() => {
        checkedAt = new Date().toISOString();
        running = undefined;
      });
    return running;
  };
  const options = { config: { ownerOnly: true } };
  app.get('/api/updates', options, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return snapshot();
  });
  app.post('/api/updates/check', options, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    await check();
    return snapshot();
  });
  if (channel !== 'off' && source) {
    let first: NodeJS.Timeout;
    let timer: NodeJS.Timeout;
    app.addHook('onReady', async () => {
      first = setTimeout(() => void check(), 1000).unref();
      timer = setInterval(() => void check(), DAY).unref();
    });
    app.addHook('onClose', async () => {
      clearTimeout(first);
      clearInterval(timer);
      await running;
    });
  }
};
export default updates;
