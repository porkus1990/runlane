import { z } from 'zod';

const versionPattern =
  /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-alpha\.(0|[1-9]\d{0,7}))?$/;
const release = z.object({
  version: z.string().regex(versionPattern),
  notes: z.string().optional(),
});
const feed = z.object({ schema: z.literal(1), releases: z.array(release).max(500) });

export function httpsAddress(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function compareVersions(left: string, right: string) {
  const a = versionPattern.exec(left);
  const b = versionPattern.exec(right);
  if (!a || !b) return null;
  for (const index of [1, 2, 3, 4]) {
    const delta = Number(a[index] ?? Infinity) - Number(b[index] ?? Infinity);
    if (delta) return Math.sign(delta);
  }
  return 0;
}

export function selectRelease(input: unknown, channel: 'alpha' | 'stable') {
  const result = feed
    .parse(input)
    .releases.filter(({ version }) => channel === 'alpha' || !version.includes('-'))
    .sort((a, b) => compareVersions(b.version, a.version) ?? 0)[0];
  return result ? { version: result.version, notes: httpsAddress(result.notes ?? '') } : null;
}

export async function readFeed(fetcher: typeof fetch, url: string) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Update feed unavailable');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 64 * 1024) throw new Error('Update feed exceeds size limit');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
