import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

type Handler = (event: unknown) => void;
const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

/** Runs the service worker script against a minimal fake of its global scope. */
function load() {
  const handlers: Record<string, Handler> = {};
  const shown: { title: string; options: { body: string; data: { path: string } } }[] = [];
  const self = {
    addEventListener: (type: string, handler: Handler) => (handlers[type] = handler),
    skipWaiting: () => undefined,
    location: { origin: 'https://runlane.test' },
    registration: {
      showNotification: async (title: string, options: (typeof shown)[number]['options']) => {
        shown.push({ title, options });
      },
    },
  };
  runInNewContext(source, { self, URL });
  return { handlers, shown };
}

async function push(data: { json: () => unknown } | null) {
  const { handlers, shown } = load();
  let waited: Promise<unknown> | undefined;
  handlers['push']!({ data, waitUntil: (p: Promise<unknown>) => (waited = p) });
  await waited;
  return shown;
}

describe('service worker push handler', () => {
  it('shows a valid payload', async () => {
    const [n] = await push({ json: () => ({ title: 'Fertig', body: 'Lauf ok', path: '/runs/1' }) });
    expect(n).toMatchObject({
      title: 'Fertig',
      options: { body: 'Lauf ok', data: { path: '/runs/1' } },
    });
  });

  it('does not throw on invalid JSON and shows a neutral notification', async () => {
    const shown = await push({
      json: () => {
        throw new SyntaxError('bad');
      },
    });
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      title: 'Runlane',
      options: { body: '', data: { path: '/' } },
    });
  });

  it.each([null, 'text', 42, ['x'], { title: 5, body: {}, path: 7 }])(
    'falls back to defaults for %j',
    async (value) => {
      const shown = await push({ json: () => value });
      expect(shown[0]).toMatchObject({
        title: 'Runlane',
        options: { body: '', data: { path: '/' } },
      });
    },
  );

  it('handles a push without data', async () => {
    expect((await push(null))[0]).toMatchObject({ title: 'Runlane' });
  });

  it('truncates long fields and rejects foreign paths', async () => {
    const [n] = await push({
      json: () => ({ title: 'T'.repeat(500), body: 'B'.repeat(5000), path: '//evil.example/x' }),
    });
    expect(n!.title).toHaveLength(100);
    expect(n!.options.body).toHaveLength(300);
    expect(n!.options.data.path).toBe('/');
    expect(
      (await push({ json: () => ({ path: 'https://evil.example' }) }))[0]!.options.data.path,
    ).toBe('/');
  });
});

describe('service worker notificationclick', () => {
  it('opens the home page instead of a foreign origin', async () => {
    const opened: string[] = [];
    const h: Record<string, Handler> = {};
    runInNewContext(source, {
      URL,
      self: {
        addEventListener: (t: string, fn: Handler) => (h[t] = fn),
        skipWaiting: () => undefined,
        location: { origin: 'https://runlane.test' },
        clients: { matchAll: async () => [], openWindow: async (u: string) => opened.push(u) },
      },
    });
    let waited: Promise<unknown> | undefined;
    h['notificationclick']!({
      notification: { close: () => undefined, data: { path: 'https://evil.example/x' } },
      waitUntil: (p: Promise<unknown>) => (waited = p),
    });
    await waited;
    expect(opened).toEqual(['https://runlane.test/']);
  });
});
