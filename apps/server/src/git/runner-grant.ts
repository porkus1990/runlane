import { isFinalStatus, type ProjectRepo } from '@werkbank/shared';
import { hashToken, randomToken, safeEqual } from '../auth/tokens.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { executionCurrent } from '../runners/execution.ts';
import { githubAppToken } from './github-app.ts';

export const RUNNER_GIT_PATH = '/api/runner-git/credential';
const PREFIX = 'wbg_';
const denied = () =>
  new AppError(403, 'github-app.grant', 'GitHub-Zugang für diesen Lauf ist nicht mehr verfügbar.');

export function issueGitGrant(ctx: AppContext, runId: string, repo: ProjectRepo): string {
  const job = ctx.repos.jobs.findByRun(runId);
  if (!job) throw denied();
  const grant = randomToken(`${PREFIX}${runId}.`);
  ctx.redactor.addSecret(grant);
  ctx.repos.jobs.update(job.id, {
    payload: {
      ...job.payload,
      git_grant: hashToken(grant),
      git_repo_id: repo.id,
      git_connection_id: repo.connection_id,
      git_owner: repo.owner,
      git_name: repo.name,
    },
  });
  return grant;
}

export async function exchangeGitGrant(
  ctx: AppContext,
  grant: string,
  capability: 'fetch' | 'inspect' | 'push' | 'pull',
) {
  if (!grant.startsWith(PREFIX) || grant.length > 200) throw denied();
  const runId = grant.slice(PREFIX.length).split('.', 1)[0]!;
  const check = () => {
    const run = ctx.repos.runs.get(runId);
    const job = ctx.repos.jobs.findByRun(runId);
    if (
      !run?.runner_id ||
      isFinalStatus(run.status) ||
      !job ||
      !executionCurrent(ctx, run) ||
      job.payload.execution_shell_locked === true ||
      typeof job.payload.git_grant !== 'string' ||
      !safeEqual(hashToken(grant), job.payload.git_grant) ||
      typeof job.payload.git_repo_id !== 'string' ||
      ['needs_input', 'awaiting_approval'].includes(run.status)
    )
      throw denied();
    const repo = ctx.repos.projectRepos.get(job.payload.git_repo_id);
    const card = ctx.repos.cards.get(run.card_id);
    if (
      !repo?.connection_id ||
      repo.provider !== 'github' ||
      !card ||
      card.archived ||
      ctx.repos.projects.get(card.project_id)?.archived !== false ||
      repo.project_id !== card.project_id ||
      repo.connection_id !== job.payload.git_connection_id ||
      repo.owner !== job.payload.git_owner ||
      repo.name !== job.payload.git_name
    )
      throw denied();
    return { ...repo, connection_id: repo.connection_id };
  };
  const repo = check();
  const token = await githubAppToken(
    ctx,
    repo.connection_id,
    repo,
    { actor: `agent:${runId}`, purpose: `git.${capability}` },
    capability,
  );
  check();
  return token;
}
