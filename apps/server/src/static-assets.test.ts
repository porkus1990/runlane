import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { createTestApp, loginOwner } from './testing/app.ts';

test('hashed assets negotiate br, gzip and identity without changing API or private index caching', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runlane-assets-'));
  try {
    const asset = '/assets/example-0123aBcD.js';
    const source = Buffer.from('export const label = ' + JSON.stringify('Bild '.repeat(400)));
    await mkdir(join(dir, 'assets'));
    await writeFile(join(dir, 'index.html'), '<html>Runlane</html>');
    await writeFile(join(dir, asset), source);
    await writeFile(join(dir, asset + '.br'), brotliCompressSync(source));
    await writeFile(join(dir, asset + '.gz'), gzipSync(source));
    const app = await createTestApp({ WERKBANK_WEB_DIST: dir });
    try {
      for (const [encoding, decoder] of [
        ['br', brotliDecompressSync],
        ['gzip', gunzipSync],
        ['identity', (x: Buffer) => x],
      ] as const) {
        const result = await app.inject({ url: asset, headers: { 'accept-encoding': encoding } });
        expect(result.statusCode).toBe(200);
        expect(result.headers['content-type']).toContain('javascript');
        expect(result.headers['content-encoding']).toBe(
          encoding === 'identity' ? undefined : encoding,
        );
        expect(result.headers['cache-control']).toContain('immutable');
        expect(result.headers.vary).toMatch(/accept-encoding/i);
        expect(decoder(result.rawPayload)).toEqual(source);
      }
      const cookies = await loginOwner(app);
      const headers = { 'accept-encoding': 'br, gzip' };
      const index = await app.inject({ url: '/', cookies, headers });
      expect(index.body).toContain('Runlane');
      expect(index.headers['cache-control']).toBe('private, no-cache');
      expect(index.headers['content-encoding']).toBeUndefined();
      expect(index.headers.link).toContain('/api/workspace');
      const me = await app.inject({ url: '/api/auth/me', cookies, headers });
      expect(me.statusCode).toBe(200);
      expect(me.headers['content-encoding']).toBeUndefined();
      expect(me.headers['cache-control']).toBe('private, no-store');
    } finally {
      await app.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
