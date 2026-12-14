/** Runs the daily backup (PLAN 15). Switched off with `WERKBANK_BACKUP=0`. */
import type { FastifyPluginAsync } from 'fastify';
import { runScheduledBackup } from '../backup/schedule.ts';

const CHECK_MS = 60 * 60 * 1000;

const backup: FastifyPluginAsync = async (app) => {
  const { config, db, repos } = app.ctx;
  // Tests run on an in-memory database; there is nothing worth keeping.
  if (!config.backupEnabled || db.$client.memory) return;

  let running: Promise<void> | null = null;
  const tick = () => {
    running ??= runScheduledBackup({
      dataDir: config.dataDir,
      backupDir: config.backupDir,
      client: db.$client,
    })
      .then((created) => {
        if (!created) return;
        repos.auditLog.create({
          actor: 'system',
          action: 'backup.created',
          details: { name: created.name },
        });
        app.log.info(`Sicherung erstellt: ${created.path}`);
      })
      .catch((error: unknown) => app.log.error(error, 'Automatische Sicherung fehlgeschlagen'))
      .finally(() => {
        running = null;
      });
  };

  let timer: NodeJS.Timeout | undefined;
  app.addHook('onReady', async () => {
    tick();
    timer = setInterval(tick, CHECK_MS);
    timer.unref();
  });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    await running;
  });
};

export default backup;
