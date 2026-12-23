/**
 * Cloud executor `cloud-github` (AP 5.4): switch, workflow template, repository check. Off by
 * default; the runner is only registered once the owner switches it on.
 */
import { warnLog } from '../log.ts';
import { readFileSync } from 'node:fs';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import { findProject } from '../board/common.ts';
import { actionsApi, WORKFLOW_FILE } from '../cloud/actions-api.ts';
import { cloudRunner } from '../cloud/runner.ts';
import { AppError, parse } from '../errors.ts';
import { gitSecret } from '@runlane/runner-core';
import { gitService } from '../git/service.ts';
import { primaryRepo } from '../runs/ready.ts';

/** Own setting key; not part of the well-known keys in `packages/shared`. */
export const CLOUD_KEY = 'cloud_github_enabled';
const TEMPLATE = readFileSync(new URL('../cloud/runlane.yml', import.meta.url), 'utf8');

const switchSchema = z.object({ enabled: z.boolean() });
const checkSchema = z.object({ project: z.string().min(1) });

const cloud: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const runner = cloudRunner(ctx);
  runner.log = warnLog(app.log);
  gitService(ctx).onWebhook((filters) => {
    for (const filter of filters) {
      if (filter.provider === 'github') runner.nudge(filter.repo);
    }
  });

  const enabled = () => ctx.repos.settings.list().find((s) => s.key === CLOUD_KEY)?.value === true;
  const state = () => ({
    enabled: enabled(),
    workflow_path: `.github/workflows/${WORKFLOW_FILE}`,
    workflow: TEMPLATE,
  });

  app.addHook('onReady', async () => {
    if (enabled()) runner.start();
  });
  app.addHook('preClose', async () => runner.stop());

  app.get('/api/cloud', async () => state());

  // Switching it on spends money at GitHub and Anthropic: only for the logged-in owner.
  app.put('/api/cloud', { config: { sessionOnly: true } }, async (request) => {
    const patch = parse(switchSchema, request.body);
    if (!patch.enabled && runner.active > 0) {
      throw new AppError(409, 'cloud.busy', 'Es laufen noch Cloud-Läufe.');
    }
    ctx.repos.settings.setValue(CLOUD_KEY, patch.enabled);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'cloud.updated',
      target: null,
      details: patch,
    });
    if (patch.enabled) runner.start();
    else runner.stop();
    return state();
  });

  /** Is the repository of a project ready? The secret at GitHub cannot be checked from here. */
  app.post('/api/cloud/check', { config: { sessionOnly: true } }, async (request) => {
    const { project: slug } = parse(checkSchema, request.body);
    const project = findProject(ctx, slug);
    const repo = primaryRepo(ctx, project.id);
    if (repo?.provider !== 'github') {
      throw new AppError(409, 'cloud.no_github_repo', 'Das Projekt hat kein GitHub-Repository.');
    }
    const token = gitSecret(gitService(ctx).runSecrets(repo, 'cloud-check'), 'TOKEN');
    if (!token) {
      throw new AppError(409, 'cloud.no_connection', 'Keine GitHub-Verbindung für das Repository.');
    }
    const api = actionsApi(token, runner.fetcher);
    try {
      return {
        repo: `${repo.owner}/${repo.name}`,
        branch: repo.default_branch,
        workflow: await api.hasWorkflow(repo),
        protection: await api.protection(repo, repo.default_branch),
      };
    } catch (error) {
      throw new AppError(502, 'cloud.github', ctx.redactor.redact((error as Error).message));
    }
  });
};

export default cloud;
