/** Evidence is only collected from the actual provider, never from webhook/agent text. */
import { createHash } from 'node:crypto';
import type { GitProvider, PullProof } from '@runlane/providers';
import type { Card, ProjectRepo, Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { browserEvidence } from '../git/browser-evidence.ts';
import { runRepo } from '../new-project/state.ts';

export const PULL_EVENT = 'automation.pull_verified';
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const proofSchema = z.object({
  run_id: z.string(),
  version: z.number(),
  repo_id: z.string(),
  url: z.string(),
  number: z.number(),
  base: z.string(),
  baseSha: sha,
  head: sha,
  acceptance: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  mergedSha: sha.nullable(),
  checks: z.array(z.string()),
  scope: z.boolean(),
  paths: z.array(z.string().max(240)).max(50).optional(),
  protectedMerge: z.boolean(),
  browser: z.object({ profile: z.string(), testedAt: z.string() }).nullable(),
});
export type Evidence = z.infer<typeof proofSchema>;

export const criteriaDigest = (card: Card) =>
  createHash('sha256').update(card.acceptance).digest('hex');

/** Empty allowlists permit a PR for a person to inspect, never an unattended write. */
export function permittedPaths(paths: string[] | null, allowed: readonly string[]) {
  if (!paths?.length || !allowed.length) return false;
  return paths.every((path) => {
    const parts = path.split('/');
    if (
      parts.some(
        (s) =>
          !s ||
          s.startsWith('.') ||
          /^(migrations?|secrets?|credentials?|CODEOWNERS|Dockerfile|deploy|infra|auth|permissions?)$/i.test(
            s,
          ),
      )
    )
      return false;
    if (/[\p{Cc}\p{Cf}\\:]|[.](?:pem|key|crt|sql|sh|exe)$/iu.test(path)) return false;
    return allowed.some((prefix) =>
      prefix.endsWith('/')
        ? path.startsWith(prefix)
        : path === prefix || path.startsWith(prefix + '/'),
    );
  });
}

export function evidenceFor(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
): Evidence | null {
  const event = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast((e) => e.type === PULL_EVENT && e.actor === 'system');
  const proof = proofSchema.safeParse(event?.payload).data;
  if (
    !event ||
    !proof ||
    !card.pr ||
    proof.run_id !== run.id ||
    proof.version !== policy.version ||
    proof.url !== card.pr.url ||
    proof.number !== card.pr.number ||
    proof.acceptance !== criteriaDigest(card) ||
    proof.repo_id !== runRepo(ctx, card)?.id ||
    (policy.repo_id && proof.repo_id !== policy.repo_id) ||
    proof.state !== card.pr.state ||
    proof.head !== run.result?.revision ||
    proof.base !== policy.branch
  )
    return null;
  // Polling runs every five minutes. An old open PR must be observed again before a decision.
  if (proof.state === 'open' && Date.now() - Date.parse(event.created_at) > 10 * 60_000)
    return null;
  return proof;
}

export function pullMatches(
  card: Card,
  run: Run,
  repo: ProjectRepo,
  policy: AutomationPolicy,
  data: PullProof,
) {
  const found = data.pull;
  const url = (
    'https://github.com/' +
    repo.owner +
    '/' +
    repo.name +
    '/pull/' +
    found.number
  ).toLowerCase();
  return (
    repo.provider === 'github' &&
    card.project_id === repo.project_id &&
    run.card_id === card.id &&
    run.status === 'succeeded' &&
    card.pr?.number === found.number &&
    found.url.toLowerCase() === url &&
    card.pr.url === found.url &&
    (!run.result?.pr_url || run.result.pr_url === found.url) &&
    found.base === policy.branch &&
    (!policy.repo_id || repo.id === policy.repo_id) &&
    found.head_sha === run.result?.revision &&
    (!run.branch || run.branch === found.head)
  );
}

export async function collectEvidence(
  ctx: AppContext,
  provider: GitProvider,
  repo: ProjectRepo,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
): Promise<Evidence | null> {
  if (
    !card.pr ||
    !provider.pullProof ||
    repo.provider !== 'github' ||
    runRepo(ctx, card)?.id !== repo.id
  )
    return null;
  const data = await provider.pullProof(repo, card.pr.number);
  if (!pullMatches(card, run, repo, policy, data)) return null;
  const { pull } = data;
  const browser = card.acceptance.includes('[browser:')
    ? await browserEvidence(
        ctx.config.browserEvidenceDir,
        card.project_id,
        repo.id,
        pull.number,
        pull.head_sha,
      )
    : undefined;
  const paths = permittedPaths(data.paths, policy.paths);
  return (
    proofSchema.safeParse({
      run_id: run.id,
      version: policy.version,
      repo_id: repo.id,
      url: pull.url,
      number: pull.number,
      base: pull.base,
      baseSha: data.baseSha,
      head: pull.head_sha,
      acceptance: criteriaDigest(card),
      state: pull.state,
      mergedSha: data.mergedSha,
      // CI names can contain foreign text. Persist only bounded identifiers for use in criteria.
      checks:
        data.checks
          ?.filter(
            (name) => name.length > 0 && name.length <= 120 && ctx.redactor.redact(name) === name,
          )
          .slice(0, 200) ?? [],
      scope: paths,
      ...(paths &&
      data.paths &&
      data.paths.length <= 50 &&
      data.paths.every((path) => ctx.redactor.redact(path) === path && path.length <= 240)
        ? { paths: data.paths }
        : {}),
      protectedMerge: !!provider.mergeProtected && data.protectedMerge,
      browser:
        browser?.status === 'passed'
          ? { profile: browser.profile, testedAt: browser.testedAt }
          : null,
    }).data ?? null
  );
}

/** Negative evidence invalidates a previous snapshot, even when the displayed rollup is unchanged. */
export function saveEvidence(ctx: AppContext, card: Card, proof: Evidence | null) {
  const last = ctx.repos.cardEvents.listByCard(card.id).findLast((e) => e.type === PULL_EVENT);
  const payload = proof ?? { unavailable: true };
  if (
    last &&
    JSON.stringify(last.payload) === JSON.stringify(payload) &&
    Date.now() - Date.parse(last.created_at) < 5 * 60_000
  )
    return;
  ctx.repos.cardEvents.create({ card_id: card.id, actor: 'system', type: PULL_EVENT, payload });
}
