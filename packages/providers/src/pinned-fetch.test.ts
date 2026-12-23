import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BlockedTargetError,
  createPinnedFetch,
  isPublicAddress,
  pinnedConnection,
  type Resolve,
} from './pinned-fetch.ts';

let server: Server;
let port: number;
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.headers.host}${req.url}`);
    if (req.url === '/redirect-internal') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest' }).end();
    } else if (req.url === '/redirect-loop') {
      res.writeHead(302, { location: '/redirect-loop' }).end();
    } else if (req.url === '/big') {
      res.end('x'.repeat(2000));
    } else res.end('ok');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

/** A resolver whose later answers differ from the first one (rebinding). */
function rebinding(first: string, later: string) {
  const calls: string[] = [];
  const resolve: Resolve = async (host) => {
    calls.push(host);
    return [{ address: calls.length === 1 ? first : later, family: 4 }];
  };
  return { resolve, calls };
}

describe('address rule', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '169.254.169.254',
    '192.168.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fd00::1',
    'fe80::1',
  ])('%s is not public', (address) => expect(isPublicAddress(address)).toBe(false));
  it.each(['8.8.8.8', '2606:4700::1111'])('%s is public', (address) =>
    expect(isPublicAddress(address)).toBe(true),
  );
});

describe('createPinnedFetch', () => {
  it('connects to the checked address even if a second answer would differ', async () => {
    // First answer: loopback (where the test server is). A second lookup would give a dead address.
    const { resolve, calls } = rebinding('127.0.0.1', '192.0.2.1');
    const pinned = createPinnedFetch({ allowInternal: true, resolve });
    const response = await pinned(`http://service.test:${port}/a`);
    expect(await response.text()).toBe('ok');
    expect(calls).toEqual(['service.test']);
    expect(seen).toContain(`service.test:${port}/a`);
  });

  it('refuses internal targets by default, including literal addresses', async () => {
    const pinned = createPinnedFetch({ resolve: async () => [{ address: '10.0.0.5', family: 4 }] });
    await expect(pinned('http://internal.test/')).rejects.toBeInstanceOf(BlockedTargetError);
    for (const host of [
      '169.254.169.254',
      '[::1]',
      '[::ffff:127.0.0.1]',
      '[fd00::1]',
      '127.0.0.1',
    ]) {
      await expect(pinned(`http://${host}:${port}/`)).rejects.toBeInstanceOf(BlockedTargetError);
    }
  });

  it('refuses when any answer is internal', async () => {
    const pinned = createPinnedFetch({
      resolve: async () => [
        { address: '8.8.8.8', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    });
    await expect(pinned('http://mixed.test/')).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it('allows internal targets only when asked to', async () => {
    const pinned = createPinnedFetch({ allowInternal: true });
    expect((await pinned(`http://127.0.0.1:${port}/ok`)).status).toBe(200);
  });

  it('checks every redirect again', async () => {
    const pinned = createPinnedFetch({
      allowInternal: true,
      allowAddress: (a) => a === '127.0.0.1',
    });
    await expect(pinned(`http://127.0.0.1:${port}/redirect-internal`)).rejects.toBeInstanceOf(
      BlockedTargetError,
    );
  });

  it('stops after the maximum number of redirects', async () => {
    const pinned = createPinnedFetch({ allowInternal: true });
    await expect(pinned(`http://127.0.0.1:${port}/redirect-loop`)).rejects.toBeInstanceOf(
      BlockedTargetError,
    );
  });

  it('does not follow redirects in manual mode and rejects them in error mode', async () => {
    const pinned = createPinnedFetch({ allowInternal: true });
    const manual = await pinned(`http://127.0.0.1:${port}/redirect-internal`, {
      redirect: 'manual',
    });
    expect(manual.status).toBe(302);
    await expect(
      pinned(`http://127.0.0.1:${port}/redirect-internal`, { redirect: 'error' }),
    ).rejects.toThrow();
  });

  it('limits the size of the response', async () => {
    const pinned = createPinnedFetch({ allowInternal: true, maxBytes: 1000 });
    await expect(pinned(`http://127.0.0.1:${port}/big`)).rejects.toThrow();
  });

  it('honours the timeout', async () => {
    const hang = createServer(() => {});
    await new Promise<void>((done) => hang.listen(0, '127.0.0.1', done));
    const p = (hang.address() as AddressInfo).port;
    const pinned = createPinnedFetch({ allowInternal: true, timeoutMs: 100 });
    await expect(pinned(`http://127.0.0.1:${p}/`)).rejects.toThrow();
    hang.closeAllConnections();
    await new Promise<void>((done) => hang.close(() => done()));
  });
});

describe('pinnedConnection', () => {
  it('keeps the name for TLS and pins the address', async () => {
    const options = pinnedConnection(new URL('https://push.example.org/x'), [
      { address: '203.0.113.7', family: 4 },
    ]);
    expect(options.host).toBe('push.example.org');
    expect(options.servername).toBe('push.example.org');
    const got = await new Promise<unknown[]>((done) =>
      options.lookup('push.example.org', { all: true }, ((_e: unknown, a: unknown[]) =>
        done(a)) as never),
    );
    expect(got).toEqual([{ address: '203.0.113.7', family: 4 }]);
    const single = await new Promise<unknown>((done) =>
      options.lookup('push.example.org', {}, ((_e: unknown, a: string, f: number) =>
        done([a, f])) as never),
    );
    expect(single).toEqual(['203.0.113.7', 4]);
  });

  it('sets no servername for literal addresses', () => {
    const options = pinnedConnection(new URL('https://[2606:4700::1111]/'), [
      { address: '2606:4700::1111', family: 6 },
    ]);
    expect(options.servername).toBeUndefined();
  });
});

describe('rebinding between check and use', () => {
  it('a later internal answer is never used for the connection', async () => {
    // Public on the first (and only) lookup; the connection would fail, never reach loopback.
    const { resolve, calls } = rebinding('192.0.2.1', '127.0.0.1');
    const pinned = createPinnedFetch({
      resolve,
      allowAddress: () => true,
      timeoutMs: 300,
    });
    const before = seen.length;
    await expect(pinned(`http://rebind.test:${port}/x`)).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(seen).toHaveLength(before);
  });
});

describe('unreachable target', () => {
  it('refuses the ports that fetch refuses without connecting', async () => {
    const { resolve, calls } = rebinding('127.0.0.1', '127.0.0.1');
    const pinned = createPinnedFetch({ allowInternal: true, resolve });
    const started = Date.now();
    await expect(pinned('http://localhost:1/')).rejects.toBeInstanceOf(BlockedTargetError);
    expect(Date.now() - started).toBeLessThan(500);
    expect(calls).toEqual([]);
  });

  it('fails fast and falls back between the checked addresses', async () => {
    const started = Date.now();
    // 192.0.2.1 (documentation range) never answers; loopback refuses at once.
    const pinned = createPinnedFetch({
      allowAddress: () => true,
      resolve: async () => [
        { address: '192.0.2.1', family: 4 },
        { address: '::1', family: 6 },
      ],
      timeoutMs: 5000,
    });
    await expect(pinned('http://down.test:1/')).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(4000);
  });
});
