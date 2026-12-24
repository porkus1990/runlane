/** The embedded runner (PLAN 3): the same runner code, connected in-process. */
import type { FastifyInstance } from 'fastify';
import {
  connectionPair,
  createExecutors,
  createPublishStep,
  RunnerAgent,
  type RunnerOptions,
} from '@runlane/runner-core';
import { createAgentSdkExecutor } from '../executors/agent-sdk.ts';
import { readEnv } from '../env.ts';
import { readRunAttachment } from '../attachments/service.ts';
import { storeRunDiff } from '../runs/diff.ts';
import { runnerHub } from './hub.ts';

export async function startEmbeddedRunner(
  app: FastifyInstance,
  options: Partial<RunnerOptions> = {},
): Promise<RunnerAgent> {
  const hub = runnerHub(app.ctx);
  const runner = new RunnerAgent({
    connect: async () => {
      const [serverSide, runnerSide] = connectionPair();
      hub.accept(serverSide, { kind: 'embedded' });
      // Read when needed: the server may start listening after the runner connected.
      // No token here: the same check, called directly.
      runnerSide.uploadDiff = async (runId, body) =>
        storeRunDiff(app.ctx, runner.runnerId!, runId, JSON.parse(body));
      runnerSide.fetchAttachment = async (runId, attachmentId, epoch) =>
        readRunAttachment(app.ctx, runner.runnerId!, runId, attachmentId, epoch);
      return Object.defineProperty(runnerSide, 'serverUrl', { get: () => localUrl(app) });
    },
    executors: [
      ...createExecutors({
        fake: readEnv(process.env, 'FAKE_EXECUTOR') === '1',
        dataDir: app.ctx.config.dataDir,
      }),
      // In the server process (PLAN 6.4): the SDK brings a native program, so it is not part of the
      // runner bundle.
      createAgentSdkExecutor({ dataDir: app.ctx.config.dataDir }),
    ],
    dataDir: app.ctx.config.dataDir,
    limits: { max_parallel: 2, resources: {} },
    afterRun: createPublishStep({ serverUrl: app.ctx.config.publicUrl }),
    log: (level, message) => app.log[level](`Eingebauter Runner: ${message}`),
    ...options,
  });
  await runner.start();
  return runner;
}

/** How the embedded runner reaches its own server over HTTP. */
function localUrl(app: FastifyInstance): string {
  const address = app.server.address();
  if (!address || typeof address === 'string') return app.ctx.config.publicUrl;
  const host = ['0.0.0.0', '::'].includes(address.address)
    ? '127.0.0.1'
    : address.family === 'IPv6'
      ? `[${address.address}]`
      : address.address;
  return `http://${host}:${address.port}`;
}
