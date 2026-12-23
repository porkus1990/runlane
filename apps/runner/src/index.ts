#!/usr/bin/env node
/** `runlane runner`: a remote runner that connects out to the server (PLAN 3). */
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import {
  attachEnvLogger,
  connectWebSocket,
  createExecutors,
  createPublishStep,
  readEnv,
  RunnerAgent,
  websocketUrl,
} from '@runlane/runner-core';
import { parseCli, USAGE } from './cli.ts';
import { assertPrivatePath, runnerAccount } from './account.ts';
import { readCredential } from './credentials.ts';
import { secureOrigin } from './pairing.ts';

// Deprecated WERKBANK_* names are reported once on stderr (E-01).
attachEnvLogger({ warn: (message) => console.warn(message) });

const args = process.argv.slice(2);
const isolated = args.indexOf('--isolated');
if (isolated >= 0) args.splice(isolated, 1);
const managed = args.indexOf('--credential-file');
let approvedProjects: string | undefined;
let options;
try {
  if (managed >= 0) {
    const account = runnerAccount(homedir());
    const path = resolve(args[managed + 1] ?? '');
    assertPrivatePath(account.home, dirname(path));
    args.splice(managed, 2);
    const credential = readCredential(path);
    if (!credential || Date.parse(credential.expires_at) <= Date.now()) {
      throw new Error(
        'Runner-Zugang ist abgelaufen. Erneuere die Kopplung mit „runner install --re-pair“.',
      );
    }
    // The paired credential wins: secret files from the environment must not compete with it.
    options = parseCli(args, {
      ...process.env,
      RUNLANE_RUNNER_TOKEN: credential.token,
      RUNLANE_RUNNER_TOKEN_FILE: '',
      WERKBANK_RUNNER_TOKEN_FILE: '',
    });
    if (
      !options ||
      options.token !== credential.token ||
      secureOrigin(options.server) !== credential.server
    ) {
      throw new Error('Zugang und Serveradresse passen nicht zusammen.');
    }
    assertPrivatePath(account.home, options.dataDir);
    approvedProjects = account.projects;
  } else {
    options = parseCli(args, process.env);
    if (options?.token.startsWith('wbp_'))
      throw new Error('Gekoppelte Zugänge benötigen den getrennten Runner-Dienst.');
    if (options && isolated >= 0) {
      const account = runnerAccount(homedir());
      assertPrivatePath(account.home, options.dataDir);
      approvedProjects = account.projects;
    }
  }
  if (options) websocketUrl(options.server);
} catch (error) {
  console.error(`${(error as Error).message}\n\n${USAGE}`);
  process.exit(1);
}
if (!options) {
  console.log(USAGE);
  process.exit(0);
}

const { server, token, dataDir } = options;
const url = new URL(server);
if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
  console.warn('Warnung: Ohne https gehen Token und Geheimnisse unverschlüsselt über das Netz.');
}

const runner = new RunnerAgent({
  ...(readEnv(process.env, 'SINGLE_RUN') === '1'
    ? { onSingleRunComplete: () => process.exit(0) }
    : {}),
  connect: () => connectWebSocket(server, token),
  executors: createExecutors({
    fake: readEnv(process.env, 'FAKE_EXECUTOR') === '1',
    dataDir: dataDir,
  }),
  dataDir,
  ...(approvedProjects ? { projectsRoot: approvedProjects, localRepoRoot: approvedProjects } : {}),
  limits: { max_parallel: options.maxParallel, resources: options.resources },
  labels: options.labels,
  display: options.display,
  afterRun: createPublishStep({ serverUrl: server }),
  log: (level, message) => console[level](`${new Date().toISOString()} ${message}`),
  onFatal: () => process.exit(1),
});

const shutdown = () => void runner.stop().then(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
await runner.start();
