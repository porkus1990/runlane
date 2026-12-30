import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { GitProvider, PullProof } from '@runlane/providers';
import { idSchema, type ProjectRepo } from '@runlane/shared';
import { hash } from '../automation/store.ts';
import { postAdapter } from '../automation/quality-socket.ts';
import type { Config } from '../config.ts';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const bound = z.strictObject({
  protocol: z.literal('runlane.merge-cas.v1'),
  project: idSchema,
  repository: idSchema,
  owner: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  number: z.number().int().positive(),
  head: sha,
  branch: z.string().min(1).max(200),
  base: sha,
});
const verified = z.strictObject({
  target: bound,
  authorized: z.literal(true),
  protected: z.literal(true),
  atomic: z.literal(true),
  ticket: z.string().regex(/^[a-zA-Z0-9_-]{24,160}$/),
});

/** A configured host adapter must transact on both refs AND on the PR and protection
 * metadata. Never turn a successful probe into a call to GitHub's head-only REST API.
 * The actual receipt remains an independent read through the regular hosting provider. */
export function protectedProvider(
  config: Config,
  repo: ProjectRepo,
  regular: GitProvider,
): GitProvider {
  const dir = config.protectedMergeDir;
  const inspect = regular.pullProof;
  if (!dir || repo.provider !== 'github' || !inspect || regular.mergeProtected) return regular;
  const post = (path: string, data: object) =>
    postAdapter(dir, config.dataDir, repo.id + '.sock', path, data);
  let capability: z.infer<typeof verified> | undefined;
  let expires = 0;
  return {
    ...regular,
    async pullProof(ref, number): Promise<PullProof> {
      capability = undefined;
      const proof = await inspect.call(regular, ref, number);
      const disabled = { ...proof, protectedMerge: false };
      if (
        proof.pull.state !== 'open' ||
        !proof.paths?.length ||
        !proof.checks?.length ||
        ref.owner !== repo.owner ||
        ref.name !== repo.name ||
        number !== proof.pull.number
      )
        return disabled;
      const target = bound.safeParse({
        protocol: 'runlane.merge-cas.v1',
        project: repo.project_id,
        repository: repo.id,
        owner: repo.owner,
        name: repo.name,
        number,
        head: proof.pull.head_sha,
        branch: proof.pull.base,
        base: proof.baseSha,
      }).data;
      if (!target) return disabled;
      const checked = verified.safeParse(await post('/v1/check', target).catch(() => null)).data;
      if (!checked || !isDeepStrictEqual(checked.target, target)) return disabled;
      expires = Date.now() + 5000;
      capability = checked;
      return { ...proof, protectedMerge: true };
    },
    async mergeProtected(ref, number, expected) {
      const proof = capability;
      capability = undefined;
      if (
        !proof ||
        Date.now() >= expires ||
        ref.owner !== repo.owner ||
        ref.name !== repo.name ||
        expected.sha !== proof.target.head ||
        number !== proof.target.number ||
        expected.base !== proof.target.branch ||
        expected.baseSha !== proof.target.base
      )
        throw new Error('Merge capability missing or stale');
      await post('/v1/merge', {
        target: proof.target,
        ticket: proof.ticket,
        operation: 'merge:' + hash(proof.target),
      });
    },
  };
}
