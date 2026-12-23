/** Runs the daily backup (PLAN 15). Switched off with `RUNLANE_BACKUP=0`. */
import type { FastifyPluginAsync } from 'fastify';
import { runPostCommand } from '../backup/post-command.ts';
import { runScheduledBackup } from '../backup/schedule.ts';
import { backupHealth } from '../backup/state.ts';
import type { AlertCode } from '../notify/service.ts';
import { notifierOf } from './notifications.ts';

const CHECK_MS = 60 * 60 * 1000;

const backup: FastifyPluginAsync = async (app) => {
  const { config, db, repos } = app.ctx;
  // Tests run on an in-memory database; there is nothing worth keeping.
  if (!config.backupEnabled || db.$client.memory) return;

  const health = backupHealth(app.ctx);
  const alert = (code: AlertCode) => {
    try {
      notifierOf(app.ctx)?.alert(code);
    } catch (error) {
      app.log.warn({ err: error }, 'Alarm zur Sicherung nicht gesendet');
    }
  };

  let running: Promise<void> | null = null;
  const tick = () => {
    running ??= runScheduledBackup({
      dataDir: config.dataDir,
      backupDir: config.backupDir,
      client: db.$client,
    })
      .then(async (created) => {
        if (!created) return;
        health.failed = false;
        repos.auditLog.create({
          actor: 'system',
          action: 'backup.created',
          details: { name: created.name },
        });
        app.log.info(`Sicherung erstellt: ${created.path}`);
        if (!config.backupPostCommand) return;
        const { outcome, program } = await runPostCommand({
          command: config.backupPostCommand,
          path: created.path,
          timeoutSeconds: config.backupPostTimeoutSeconds,
        });
        health.hookFailed = outcome !== 'ok';
        if (outcome === 'ok') return;
        // Neither the path nor the output of the hook is logged.
        app.log.error({ program, outcome }, 'Sicherungs-Hook fehlgeschlagen');
        repos.auditLog.create({
          actor: 'system',
          action: 'backup.hook_failed',
          details: { outcome },
        });
        alert('backup_hook_failed');
      })
      .catch((error: unknown) => {
        app.log.error({ err: error }, 'Automatische Sicherung fehlgeschlagen');
        const first = !health.failed;
        health.failed = true;
        if (!first) return;
        repos.auditLog.create({ actor: 'system', action: 'backup.failed', details: {} });
        alert('backup_failed');
      })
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
