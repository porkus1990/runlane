import { idSchema, type Actor } from '@werkbank/shared';
import { z } from 'zod';
import { findCard } from '../board/common.ts';
import {
  azureConfig,
  azureGuid,
  azureNumber,
  azureOrigin,
  azureRepository,
  azureWorkItem,
  azureWorkItemPath,
  matchesAzureProject,
} from '../connections/azure.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import {
  client,
  denied,
  digest,
  invalid,
  revision,
  stale,
  unavailable,
  type Client,
} from './http.ts';
import { linkFor } from './links.ts';
import type { Source } from './sources.ts';

const id = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .transform(Number)
  .pipe(z.number().max(2147483647));
const sha = z
  .string()
  .regex(/^[a-f0-9]{40}$/i)
  .transform((value) => value.toLowerCase());
const branch = z.string().regex(/^refs\/heads\/[\w./-]{1,250}$/);
export const azureReviewInput = z.strictObject({
  repositories: idSchema,
  pipelines: idSchema,
  pullRequest: id,
  build: id,
});
const workItemRequest = async (c: Client, key: string, project: string) => {
  if (!id.safeParse(key).success) throw invalid();
  const result = azureWorkItem.safeParse(await c.call(azureWorkItemPath(key)));
  if (!result.success) throw unavailable();
  if (
    String(result.data.id) !== key ||
    !matchesAzureProject(project, result.data.fields['System.TeamProject'])
  )
    throw denied();
  return result.data;
};

export async function azureSource(c: Client, key: string): Promise<Source> {
  const target = azureConfig(c.conn.config);
  if (target.access !== 'work_items') throw denied();
  const item = await workItemRequest(c, key, target.azureProject);
  return {
    id: key,
    key,
    title: item.fields['System.Title'],
    body: item.fields['System.State'],
    version: String(item.rev),
    url:
      azureOrigin(target.tenant) +
      '/' +
      encodeURIComponent(target.azureProject) +
      '/_workitems/edit/' +
      key,
  };
}

const pullRequestSchema = z.object({
  pullRequestId: azureNumber,
  status: z.enum(['active', 'completed', 'abandoned']),
  isDraft: z.boolean().optional(),
  repository: azureRepository,
  sourceRefName: branch,
  targetRefName: branch,
  forkSource: z.unknown().nullish(),
  lastMergeSourceCommit: z.object({ commitId: sha }),
});
const buildSchema = z.object({
  id: azureNumber,
  project: z.object({ id: azureGuid, name: z.string() }),
  repository: z.object({ id: azureGuid, type: z.literal('TfsGit') }),
  sourceBranch: branch,
  sourceVersion: sha,
  status: z.enum(['none', 'inProgress', 'completed', 'cancelling', 'postponed', 'notStarted']),
  result: z.enum(['none', 'succeeded', 'partiallySucceeded', 'failed', 'canceled']).optional(),
});
const configuration = z.object({
  id: azureNumber,
  isBlocking: z.boolean(),
  isEnabled: z.boolean(),
});
const evaluations = z.array(
  z.object({
    configuration,
    artifactId: z.string(),
    status: z.string(),
  }),
);
function completeList<T>(payload: unknown, values: z.ZodType<T[]>) {
  const result = z
    .object({ count: z.number().int().nonnegative(), value: values })
    .safeParse(payload);
  if (!result.success || result.data.count !== result.data.value.length) throw unavailable();
  return result.data.value;
}

export async function inspectAzure(
  ctx: AppContext,
  actor: Actor,
  cardRef: string,
  input: z.output<typeof azureReviewInput>,
  comments?: Client,
) {
  const { card, project } = findCard(ctx, cardRef);
  const link = linkFor(ctx, card.id);
  if (card.archived || project.archived || !link || card.external_ref?.provider !== 'azure_devops')
    throw denied();
  const item = client(ctx, link.connection, actor);
  const repos = client(ctx, input.repositories, actor);
  const build = client(ctx, input.pipelines, actor);
  if (
    [item, repos, build, ...(comments ? [comments] : [])].some(
      (c) => c.conn.type !== 'azure_devops',
    )
  )
    throw denied();
  const target = azureConfig(item.conn.config);
  const git = azureConfig(repos.conn.config);
  const pipeline = azureConfig(build.conn.config);
  const write = comments && azureConfig(comments.conn.config);
  const sameTarget = (connection: typeof git) =>
    connection.scope === project.id &&
    connection.tenant === target.tenant &&
    matchesAzureProject(connection.azureProject, target.azureProject);
  if (
    target.access !== 'work_items' ||
    git.access !== 'repos' ||
    pipeline.access !== 'pipelines' ||
    !sameTarget(target) ||
    !sameTarget(git) ||
    !sameTarget(pipeline) ||
    (write && (write.access !== 'comments' || !sameTarget(write))) ||
    item.stamp !== link.stamp ||
    pipeline.repository !== git.repository ||
    card.external_ref.id !== link.item
  )
    throw stale();

  const repository = git.repository;
  const prPath =
    '/_apis/git/repositories/' +
    git.repository +
    '/pullrequests/' +
    input.pullRequest +
    '?api-version=7.1';
  async function pullRequest() {
    const response = pullRequestSchema.safeParse(await repos.call(prPath));
    if (!response.success) throw unavailable();
    const pr = response.data;
    if (
      pr.pullRequestId !== input.pullRequest ||
      pr.repository.id !== repository ||
      !matchesAzureProject(git.azureProject, pr.repository.project.name) ||
      pr.forkSource ||
      !['active', 'completed'].includes(pr.status) ||
      pr.isDraft
    )
      throw stale();
    return pr;
  }
  const pr = await pullRequest();
  const artifact =
    'vstfs:///CodeReview/CodeReviewId/' + pr.repository.project.id + '/' + input.pullRequest;
  const [workItem, rawBuild, required, results, linked] = await Promise.all([
    workItemRequest(comments ?? item, link.item, target.azureProject),
    build.call('/_apis/build/builds/' + input.build + '?api-version=7.1'),
    repos.call(
      '/_apis/git/policy/configurations?api-version=7.1&repositoryId=' +
        git.repository +
        '&refName=' +
        encodeURIComponent(pr.targetRefName),
      { complete: true },
    ),
    repos.call(
      '/_apis/policy/evaluations?api-version=7.1-preview.1&artifactId=' +
        encodeURIComponent(artifact),
      { complete: true },
    ),
    repos.call(
      '/_apis/git/repositories/' +
        git.repository +
        '/pullRequests/' +
        input.pullRequest +
        '/workitems?api-version=7.1',
      { complete: true },
    ),
  ]);
  const workItems = completeList(linked, z.array(z.object({ id: azureNumber })));
  if (!workItems.some(({ id }) => id === workItem.id)) throw azureBlocked();
  if (String(workItem.rev) !== link.version || digest(pr) !== digest(await pullRequest()))
    throw stale();
  const parsedBuild = buildSchema.safeParse(rawBuild);
  if (!parsedBuild.success) throw unavailable();
  const run = parsedBuild.data;
  if (
    run.id !== input.build ||
    run.project.id !== pr.repository.project.id ||
    !matchesAzureProject(target.azureProject, run.project.name) ||
    run.repository.id !== git.repository ||
    run.sourceBranch !== pr.sourceRefName ||
    run.sourceVersion !== pr.lastMergeSourceCommit.commitId
  )
    throw stale();

  const configurations = completeList(required, z.array(configuration));
  const result = completeList(results, evaluations);
  if (result.some((entry) => entry.artifactId.toLowerCase() !== artifact.toLowerCase()))
    throw stale();
  const policies = configsBlocked(configurations, result);
  const status =
    run.status !== 'completed' ? 'pending' : run.result === 'succeeded' ? 'passed' : 'failed';
  const base = azureOrigin(target.tenant) + '/' + encodeURIComponent(target.azureProject);
  const evidence = {
    workItem: workItem.id,
    repository: git.repository,
    branch: pr.sourceRefName,
    targetBranch: pr.targetRefName,
    pullRequest: pr.pullRequestId,
    commit: run.sourceVersion,
    build: run.id,
    status,
    policies,
    ready: status === 'passed' && policies.length === 0,
    pullRequestUrl: base + '/_git/' + git.repository + '/pullrequest/' + input.pullRequest,
  };
  function fresh() {
    for (const c of [item, repos, build, ...(comments ? [comments] : [])])
      if (revision(ctx, c.conn.id) !== c.stamp) throw stale();
    if (
      digest(linkFor(ctx, card.id)) !== digest(link) ||
      digest(ctx.repos.cards.get(card.id)) !== digest(card) ||
      digest(ctx.repos.projects.get(project.id)) !== digest(project)
    )
      throw stale();
  }
  fresh();
  const stamp = digest([item.stamp, repos.stamp, build.stamp]);
  const token = digest([actor, card.id, card.updated_at, link, stamp, evidence]);
  return {
    evidence,
    fresh,
    stamp,
    token,
    save(confirmed: string) {
      if (token !== confirmed) throw stale();
      if (!evidence.ready) throw azureBlocked();
      return ctx.db.transaction(
        () => {
          fresh();
          const key = evidenceKey(card.id);
          const previous = ctx.repos.settings.findByKey(key)?.value;
          const receipt = { project: project.id, evidence, stamp };
          if (digest(previous) !== digest(receipt)) {
            ctx.repos.settings.setValue(key, receipt);
            ctx.repos.auditLog.create({
              action: 'flow.azure_linked',
              actor,
              target: card.id,
              details: {
                workItem: evidence.workItem,
                repository: evidence.repository,
                pullRequest: evidence.pullRequest,
                commit: evidence.commit,
                build: evidence.build,
              },
            });
          }
          return evidence;
        },
        { behavior: 'immediate' },
      );
    },
  };
}

const evidenceKey = (card: string) => 'flow.azure.' + card;

export function savedAzure(ctx: AppContext, cardRef: string) {
  const { card, project } = findCard(ctx, cardRef);
  if (card.external_ref?.provider !== 'azure_devops') throw denied();
  const receipt = z
    .object({
      project: idSchema,
      evidence: z.record(z.string(), z.unknown()),
    })
    .safeParse(ctx.repos.settings.findByKey(evidenceKey(card.id))?.value);
  return receipt.success && receipt.data.project === project.id ? receipt.data.evidence : null;
}

function configsBlocked(
  configurations: z.output<typeof configuration>[],
  results: z.output<typeof evaluations>,
) {
  const required = new Set(
    [...configurations, ...results.map(({ configuration }) => configuration)]
      .filter((policy) => policy.isEnabled && policy.isBlocking)
      .map((policy) => policy.id),
  );
  return [...required].filter((id) => {
    const entries = results.filter(({ configuration }) => configuration.id === id);
    const evaluation = entries[0];
    return (
      entries.length !== 1 ||
      evaluation?.status !== 'approved' ||
      !evaluation.configuration.isEnabled ||
      !evaluation.configuration.isBlocking
    );
  });
}

export const azureCommentPath = (ticket: string) =>
  '/_apis/wit/workItems/' + ticket + '/comments?api-version=7.1-preview.4&format=markdown';

export const azureBlocked = () =>
  new AppError(422, 'flows.azure_blocked', 'Build und erforderliche Branchrichtlinien prüfen.');
