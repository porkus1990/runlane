/** Runner connections (PLAN 6.1) and the list of registered runners. */
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { createRepositories } from '@runlane/db';
import { warnLog } from '../log.ts';
import type { FastifyPluginAsync } from 'fastify';
import { RUNNER_WS_PATH } from '@runlane/runner-core';
import { RUNNER_VERSION } from '@runlane/runner-core/version';
import { idSchema, publicApiTokenSchema } from '@runlane/shared';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';
import { socketConnection } from '../runners/socket.ts';
import { isWorkerToken, issueWorkerToken } from '../runners/worker-token.ts';
import { runLimits } from '../runs/limits.ts';

const workerTokenSchema = z
  .object({ run_id: idSchema.optional(), project_id: idSchema.optional() })
  .refine((body) => body.run_id !== undefined || body.project_id !== undefined, {
    message: 'run_id oder project_id fehlt.',
  });

const DOWNLOAD = '/api/runners/download';
const SETUP = '/api/runners/setup';
const PACKAGE_MARKER = `// Runlane Runner ${RUNNER_VERSION}\n`;
const ownerOnly = { config: { ownerOnly: true } };

async function runnerArtifact(
  path: string,
  marker: string,
): Promise<{ file: FileHandle; size: number } | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  if (!file) return null;
  let valid = false;
  try {
    const stats = await file.stat();
    if (!stats.isFile()) return null;
    const header = Buffer.alloc(160);
    await file.read(header, 0, header.length, 0);
    if (!header.toString('utf8').includes(marker)) return null;
    valid = true;
    return { file, size: stats.size };
  } finally {
    if (!valid) await file.close();
  }
}

async function hasArtifact(path: string, marker: string) {
  const artifact = await runnerArtifact(path, marker);
  if (!artifact) return false;
  await artifact.file.close();
  return true;
}

const runners: FastifyPluginAsync = async (app) => {
  const hub = runnerHub(app.ctx);
  const { config, repos, db, live } = app.ctx;

  app.get('/api/runners', async () => ({ runners: repos.runners.list() }));

  app.get('/api/runners/readiness', ownerOnly, async (request, reply) => {
    const { project_id } = parse(z.object({ project_id: idSchema }), request.query);
    if (!repos.projects.get(project_id)) throw notFound();
    const now = new Date().toISOString();
    const eligible = new Set(
      repos.apiTokens
        .list()
        .filter(
          (token) =>
            token.project_id === project_id &&
            token.scopes.includes('runner') &&
            (!token.expires_at || token.expires_at > now),
        )
        .map(({ id }) => id),
    );
    const runners = repos.runners
      .list()
      .flatMap(({ id, name, kind, status, capabilities, version, token_id }) =>
        kind === 'remote' && token_id && eligible.has(token_id)
          ? [
              {
                id,
                name,
                kind,
                status: hub.isConnected(id) ? status : 'offline',
                capabilities,
                version,
              },
            ]
          : [],
      );
    return reply.header('Cache-Control', 'no-store').send({ runners });
  });

  app.get('/api/runners/package', ownerOnly, async (_request, reply) => {
    const [available, setup] = await Promise.all([
      hasArtifact(config.runnerDist, PACKAGE_MARKER),
      hasArtifact(config.runnerSetup, '#!/usr/bin/env bash\n'),
    ]);
    return reply.header('Cache-Control', 'no-store').send({
      available,
      version: RUNNER_VERSION,
      url: available ? DOWNLOAD : null,
      setup_url: setup ? SETUP : null,
    });
  });

  app.get(DOWNLOAD, ownerOnly, async (_request, reply) => {
    const artifact = await runnerArtifact(config.runnerDist, PACKAGE_MARKER);
    if (!artifact) throw notFound();
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="runlane-runner.mjs"')
      .header('Content-Length', artifact.size)
      .type('application/octet-stream')
      .send(artifact.file.createReadStream());
  });

  app.get(SETUP, ownerOnly, async (_request, reply) => {
    const artifact = await runnerArtifact(config.runnerSetup, '#!/usr/bin/env bash\n');
    if (!artifact) throw notFound();
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="runner-account.sh"')
      .header('Content-Length', artifact.size)
      .type('application/octet-stream')
      .send(artifact.file.createReadStream());
  });

  app.delete('/api/runners/session', { config: { scopes: ['runner'] } }, async (request, reply) => {
    if (request.auth?.kind !== 'token')
      throw new AppError(403, 'runners.token_required', 'Runner brauchen ein API-Token.');
    const id = request.auth.token.id;
    db.transaction((tx) => {
      const { apiTokens, auditLog } = createRepositories(tx);
      if (!apiTokens.delete(id)) throw notFound();
      auditLog.create({ actor: `token:${id}`, action: 'api_token.deleted', target: id });
    });
    live.revoke('token', id);
    return reply.status(204).send();
  });

  // One-time worker token (HW-1): bound to a project and, with `run_id`, to exactly that run.
  app.post('/api/runners/worker-tokens', async (request, reply) => {
    const { repos } = app.ctx;
    const input = parse(workerTokenSchema, request.body);
    // A worker token cannot mint further tokens.
    if (request.auth?.kind === 'token' && isWorkerToken(request.auth.token)) {
      throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
    }
    const run = input.run_id ? repos.runs.get(input.run_id) : undefined;
    if (input.run_id && !run) throw notFound();
    const card = run ? repos.cards.get(run.card_id) : undefined;
    const projectId = card?.project_id ?? input.project_id!;
    if (input.project_id && card && input.project_id !== card.project_id) throw notFound();
    const project = repos.projects.get(projectId);
    if (!project) throw notFound();
    // A project-bound token only reaches its own project.
    if (request.auth?.kind === 'token' && request.auth.token.project_id) {
      if (request.auth.token.project_id !== project.id) {
        throw new AppError(403, 'auth.forbidden', 'Keine Projektberechtigung.');
      }
    }
    if (run && run.status !== 'queued') {
      throw new AppError(
        409,
        'runners.worker_run_not_queued',
        'Der Lauf wartet nicht mehr auf einen Runner.',
      );
    }
    const maxRuntimeMin = run && card ? runLimits(app.ctx, card, project).max_runtime_min : null;
    const { token, secret } = issueWorkerToken(app.ctx, {
      projectId: project.id,
      runId: run?.id ?? null,
      maxRuntimeMin,
    });
    // Binding and expiry are recorded; the token value never is.
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'runner.worker_token_issued',
      target: token.id,
      details: { project_id: project.id, run_id: run?.id ?? null, expires_at: token.expires_at },
    });
    return reply.status(201).send({
      token: publicApiTokenSchema.parse(token),
      secret,
      expires_at: token.expires_at,
    });
  });

  app.get(
    RUNNER_WS_PATH,
    {
      websocket: true,
      config: { scopes: ['runner'] },
      // A logged-in browser passes the guard, but only a token can be a runner.
      preValidation: async (request) => {
        if (
          app.ctx.config.team &&
          request.auth?.kind === 'token' &&
          (!request.auth.token.project_id || !request.auth.token.expires_at)
        ) {
          throw new AppError(
            403,
            'runners.team_scope',
            'Bitte Runner mit Projekt und Ablaufdatum neu koppeln.',
          );
        }
        if (request.auth?.kind !== 'token') {
          throw new AppError(403, 'runners.token_required', 'Runner brauchen ein API-Token.');
        }
      },
    },
    (socket, request) => {
      if (request.auth?.kind !== 'token') return socket.close(1008);
      // A worker token may expire while its run is going; the hub ends it with the run (HW-1).
      const release = app.ctx.live.watch(request.auth, app.ctx, () => socket.close(1008), {
        ignoreExpiry: isWorkerToken(request.auth.token),
      });
      socket.once('close', release);
      hub.accept(socketConnection(socket), { kind: 'remote', token: request.auth.token });
    },
  );

  app.addHook('onReady', async () => hub.start({ log: warnLog(app.log) }));
  app.addHook('preClose', async () => hub.close());
};

export default runners;
