import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { idSchema } from '@werkbank/shared';
import { z } from 'zod';

const proof = z.object({
  project: idSchema,
  profile: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  attempt: z.literal('review'),
  source: z.literal('local_preview'),
  role: z.literal('synthetic_test_account'),
  testedAt: z.iso.datetime(),
  device: z.enum(['desktop', 'mobile']),
  status: z.enum(['passed', 'failed']),
  screenshot: z.literal('preview.png').optional(),
  screenshotPhase: z.literal('before_login').optional(),
  screenshotSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

async function bounded(path: string, max: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > max || stat.nlink !== 1)
      throw new Error('Invalid artifact');
    const data = Buffer.alloc(stat.size);
    if ((await file.read(data)).bytesRead !== stat.size) throw new Error('Incomplete artifact');
    return data;
  } finally {
    await file.close();
  }
}

/** Read-only, operator-controlled export of the E03 worker. Never resolve a path from PR data. */
export async function browserEvidence(
  root: string | undefined,
  project: string,
  repository: string,
  number: number,
  revision: string,
  now = Date.now(),
) {
  if (!root) return undefined;
  const absent = { status: 'unavailable' as const };
  if (
    !idSchema.safeParse(project).success ||
    !idSchema.safeParse(repository).success ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    !/^[a-f0-9]{40}$/.test(revision)
  )
    return absent;
  try {
    const dir = join(await realpath(root), project, repository, String(number), revision, 'review');
    if ((await realpath(dir)) !== dir) return absent;
    const record = proof.parse(
      JSON.parse((await bounded(join(dir, 'result.json'), 16384)).toString()),
    );
    const age = now - Date.parse(record.testedAt);
    if (
      record.project !== project ||
      record.revision !== revision ||
      !Number.isFinite(age) ||
      age < 0 ||
      age >= 86400000
    )
      return absent;
    if (record.status === 'failed') return { status: 'failed' as const };
    if (!record.screenshot || !record.screenshotPhase || !record.screenshotSha256) return absent;
    const bytes = await bounded(join(dir, 'preview.png'), 2 * 1024 * 1024);
    if (
      bytes.length < 33 ||
      bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
      bytes.readUInt32BE(16) !== (record.device === 'desktop' ? 2160 : 585) ||
      bytes.readUInt32BE(20) !== (record.device === 'desktop' ? 1410 : 1266) ||
      createHash('sha256').update(bytes).digest('hex') !== record.screenshotSha256
    )
      return absent;
    return {
      status: 'passed' as const,
      testedAt: record.testedAt,
      profile: record.profile,
      device: record.device,
      screenshot: 'data:image/png;base64,' + bytes.toString('base64'),
    };
  } catch {
    return absent;
  }
}
