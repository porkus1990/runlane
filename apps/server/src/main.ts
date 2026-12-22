/** `werkbank serve`: HTTP server and the embedded runner. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { lockServer } from '@werkbank/db/server-lock';
import { openDatabase } from '@werkbank/db';
import { buildApp } from './app.ts';
import { rehearseTransfer } from './backup/transfer.ts';
import { backupCommand } from './backup/cli.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { loadConfig, ROOT } from './config.ts';
import { secretsCommand } from './vault/cli.ts';

const command = process.argv[2] ?? 'serve';
if (!['serve', 'secrets', 'backup', 'restore', 'transfer-check'].includes(command)) {
  console.error(
    `Unbekannter Befehl „${command}“. Verfügbar: serve, secrets rotate, backup, restore, transfer-check`,
  );
  process.exit(1);
}

// Variables that are already set win over the file. Loaded here instead of with `--env-file-if-exists`,
// which makes `node --watch` crash when there is no .env.
const envFile = join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

if (command === 'secrets') process.exit(secretsCommand(process.argv.slice(3), process.env));
if (command === 'backup' || command === 'restore') {
  process.exit(await backupCommand(command, process.argv.slice(3), process.env));
}

// Node opens its debugger on SIGUSR1, which would let an agent of the same user read this process.
process.on('SIGUSR1', () => {});

const config = loadConfig(process.env);
if (command === 'transfer-check') {
  console.log(
    JSON.stringify(
      await rehearseTransfer(config.dataDir, config.backupDir, config.masterKey),
      null,
      2,
    ),
  );
  process.exit(0);
}
const unlock = lockServer(config.dataDir);
const db = openDatabase(join(config.dataDir, 'werkbank.db'));
const app = await buildApp({ config, db });

// `WERKBANK_EMBEDDED_RUNNER=0` leaves all runs to remote runners.
await app.ready();
const embedded = config.embeddedRunner ? await startEmbeddedRunner(app) : null;

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  await embedded?.stop();
  await app.close();
  db.$client.close();
  unlock();
  process.exit(0);
};
if (process.send && process.env.WERKBANK_SOLO_LAUNCHER === '1')
  process.once('disconnect', () => void shutdown());
if (process.send && process.env.WERKBANK_SOLO_LAUNCHER === '1')
  process.on('message', (message: unknown) => {
    if (message && typeof message === 'object' && 'type' in message && message.type === 'solo-stop')
      void shutdown();
  });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
if (process.send && process.env.WERKBANK_SOLO_LAUNCHER === '1')
  process.send({ type: 'solo-ready', setupToken: app.ctx.setupToken });
// Printed regardless of the log level; Playwright waits for this line.
console.log(`Runlane läuft auf Port ${config.port}`);
if (!existsSync(join(config.webDist, 'index.html'))) {
  app.log.warn(
    'Keine gebaute Weboberfläche gefunden: pnpm build ausführen, oder pnpm dev nutzen und Links mit Port 5173 öffnen.',
  );
}
