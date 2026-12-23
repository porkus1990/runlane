/** Schedules (AP 4.1): the minute tick, the preview for the card panel and the catch-up setting. */
import { warnLog } from '../log.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { scheduleSchema, type Schedule } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { AppError, parse } from '../errors.ts';
import { checkSchedule, isTimeZone, nextRuns } from '../schedule/cron.ts';
import { describeCron } from '../schedule/describe.ts';
import { parseGerman, type ScheduleTranslator } from '../schedule/german.ts';
import { CATCH_UP_KEY, catchUp, scheduler } from '../schedule/scheduler.ts';

const MINUTE_MS = 60_000;
const PREVIEW_COUNT = 3;

const previewSchema = z.union([
  z.object({ text: z.string().trim().min(1).max(300), tz: z.string().min(1).optional() }),
  z.object({ schedule: scheduleSchema }),
]);
const patchSchema = z.object({ catch_up: z.boolean() });

declare module 'fastify' {
  interface FastifyInstance {
    /** Set by a plugin that can read sentences the built-in parser cannot. */
    scheduleTranslator?: ScheduleTranslator;
  }
}

const schedules: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = scheduler(ctx);
  service.log = warnLog(app.log);

  let timer: NodeJS.Timeout | undefined;
  const guarded = (work: () => void) => {
    try {
      work();
    } catch (error) {
      app.log.error({ err: error }, 'scheduler failed');
    }
  };
  // Shortly after every full minute, so that "8:00" starts at 8:00.
  const plan = () => {
    timer = setTimeout(
      () => {
        guarded(() => service.tick());
        plan();
      },
      MINUTE_MS - (Date.now() % MINUTE_MS) + 500,
    );
    timer.unref();
  };
  let syncQueued = false;
  // A new or changed schedule gets its next occurrence at once.
  const unsubscribe = ctx.events.subscribe({
    close: () => {},
    send: (event) => {
      if (event.type === 'card.created' || event.type === 'card.updated') {
        // Many card events in one go (an import, the sync) share one pass.
        if (syncQueued) return;
        syncQueued = true;
        queueMicrotask(() => {
          syncQueued = false;
          if (ctx.db.$client.open) guarded(() => service.sync());
        });
      }
    },
  });
  app.addHook('onReady', async () => {
    guarded(() => service.tick());
    plan();
  });
  app.addHook('preClose', async () => {
    clearTimeout(timer);
    unsubscribe();
  });

  const settings = () => ({
    catch_up: catchUp(ctx),
    timezone: ctx.repos.settings.getValue('timezone'),
  });
  app.get('/api/schedule', async () => settings());

  app.patch('/api/schedule', { config: { sessionOnly: true } }, async (request) => {
    const patch = parse(patchSchema, request.body);
    ctx.repos.settings.setValue(CATCH_UP_KEY, patch.catch_up);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'schedule.updated',
      target: null,
      details: patch,
    });
    return settings();
  });

  /** What a sentence or schedule means, for the confirmation before saving. Stores nothing. */
  app.post('/api/schedule/preview', async (request) => {
    const body = parse(previewSchema, request.body);
    const now = new Date();
    let schedule: Schedule;
    if ('schedule' in body) {
      // A stored schedule may lie in the past; showing it must still work.
      schedule = body.schedule;
      if ('cron' in schedule) checkSchedule({ ...schedule, until: null }, now);
    } else {
      const timeZone = body.tz ?? ctx.repos.settings.getValue('timezone');
      if (!isTimeZone(timeZone)) {
        throw new AppError(400, 'schedule.invalid', `Unbekannte Zeitzone „${timeZone}“.`);
      }
      try {
        schedule = parseGerman(body.text, { now, timeZone });
      } catch (error) {
        const other = await app.scheduleTranslator?.translate(body.text, { now, timeZone });
        if (!other) throw error;
        schedule = scheduleSchema.parse(other);
      }
      checkSchedule(schedule, now);
    }
    return 'at' in schedule
      ? { schedule, description: null, next: [schedule.at] }
      : {
          schedule,
          description: describeCron(schedule.cron),
          next: nextRuns(schedule, now, PREVIEW_COUNT).map((d) => d.toISOString()),
        };
  });
};

export default schedules;
