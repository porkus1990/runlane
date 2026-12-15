#!/usr/bin/env node
/** `werkbank runner`: a remote runner that connects out to the server (PLAN 3). */
import {
  connectWebSocket,
  createExecutors,
  createPublishStep,
  RunnerAgent,
  websocketUrl,
} from '@werkbank/runner-core';
import { parseCli, USAGE } from './cli.ts';

let options;
try {
  options = parseCli(process.argv.slice(2), process.env);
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
  ...(process.env.WERKBANK_SINGLE_RUN === '1'
    ? { onSingleRunComplete: () => process.exit(0) }
    : {}),
  connect: () => connectWebSocket(server, token),
  executors: createExecutors({
    fake: process.env.WERKBANK_FAKE_EXECUTOR === '1',
    dataDir: dataDir,
  }),
  dataDir,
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
