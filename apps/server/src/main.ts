/** `runlane serve`: HTTP server and the embedded runner. */
import { recoveryCommand } from './backup/recovery.ts';
import { cliErr, cliOut } from './cli-output.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { lockServer } from '@runlane/db/server-lock';
import {
  databasePathIn,
  DatabaseTooNewError,
  openDatabase,
  type DatabaseHandle,
} from '@runlane/db';
import { buildApp } from './app.ts';
import { rehearseTransfer } from './backup/transfer.ts';
import { backupCommand } from './backup/cli.ts';
import { acquireInstanceLock, InstanceBusyError, type InstanceLock } from './instance-lock.ts';
import { createShutdown } from './lifecycle.ts';
import { secureDatabaseFiles } from './data-permissions.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { loadConfig, ROOT } from './config.ts';
import { attachEnvLogger, readEnv } from './env.ts';
import { secretsCommand } from './vault/cli.ts';

const command = process.argv[2] ?? 'serve';
if (!['serve', 'secrets', 'backup', 'restore', 'recovery', 'transfer-check'].includes(command)) {
  cliErr(
    `Unbekannter Befehl „${command}“. Verfügbar: serve, secrets rotate, backup, restore, recovery, transfer-check`,
  );
  process.exit(1);
}

// Variables that are already set win over the file. Loaded here instead of with `--env-file-if-exists`,
// which makes `node --watch` crash when there is no .env.
const envFile = join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Subcommands have no server logger; deprecation warnings go to stderr.
attachEnvLogger({ warn: (message) => cliErr(message) });

if (command === 'secrets') process.exit(secretsCommand(process.argv.slice(3), process.env));
if (command === 'backup' || command === 'restore') {
  process.exit(await backupCommand(command, process.argv.slice(3), process.env));
}

// Node opens its debugger on SIGUSR1, which would let an agent of the same user read this process.
process.on('SIGUSR1', () => {});

const config = loadConfig(process.env);
if (command === 'recovery') process.exit(recoveryCommand(process.argv.slice(3), config));
if (command === 'transfer-check') {
  cliOut(
    JSON.stringify(
      await rehearseTransfer(config.dataDir, config.backupDir, config.masterKey),
      null,
      2,
    ),
  );
  process.exit(0);
}
// One server per data directory: taken before the database is opened (HO-2).
let lock: InstanceLock;
try {
  lock = acquireInstanceLock(config.dataDir);
} catch (error) {
  if (!(error instanceof InstanceBusyError)) throw error;
  cliErr(error.message);
  process.exit(1);
}
// Safety net for crashes; the orderly shutdown releases the lock itself.
process.on('exit', () => lock.release());
// The writer lock that restore and transfer-check test for.
const unlock = lockServer(config.dataDir);
// A database from a newer version is refused before anything is changed (HD-3).
let db: DatabaseHandle;
try {
  db = openDatabase(databasePathIn(config.dataDir));
} catch (error) {
  if (!(error instanceof DatabaseTooNewError)) throw error;
  unlock();
  lock.release();
  cliErr(error.message);
  process.exit(1);
}
const app = await buildApp({ config, db });
// Deprecated WERKBANK_* names found while loading the configuration are reported once (E-01).
attachEnvLogger(app.log);
secureDatabaseFiles(databasePathIn(config.dataDir), config.dataDir, app.log);

// `RUNLANE_EMBEDDED_RUNNER=0` leaves all runs to remote runners.
await app.ready();
const embedded = config.embeddedRunner ? await startEmbeddedRunner(app) : null;

const shutdown = createShutdown({
  app,
  embedded,
  closeDatabase: () => {
    // Folds the write-ahead log into the database file so that a copy of the file is complete.
    db.$client.pragma('wal_checkpoint(TRUNCATE)');
    db.$client.close();
  },
  releaseLock: () => {
    unlock();
    lock.release();
  },
  timeoutMs: config.shutdownTimeoutSeconds * 1000,
  exit: (code) => process.exit(code),
});
if (process.send && readEnv(process.env, 'SOLO_LAUNCHER') === '1') {
  process.once('disconnect', () => void shutdown('disconnect'));
  process.on('message', (message: unknown) => {
    if (message && typeof message === 'object' && 'type' in message && message.type === 'solo-stop')
      void shutdown('solo-stop');
  });
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.port, host: config.host });
if (process.send && readEnv(process.env, 'SOLO_LAUNCHER') === '1')
  process.send({ type: 'solo-ready', setupToken: app.ctx.setupToken });
// Printed regardless of the log level; Playwright waits for this line.
cliOut(`Runlane läuft auf Port ${config.port}`);
if (!existsSync(join(config.webDist, 'index.html'))) {
  app.log.warn(
    'Keine gebaute Weboberfläche gefunden: pnpm build ausführen, oder pnpm dev nutzen und Links mit Port 5173 öffnen.',
  );
}
