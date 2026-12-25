/**
 * Notification settings and the sending service (AP 3.5). Everything needs a browser session: a
 * token, least of all one an agent can reach, must not redirect notifications. The instance
 * settings belong to the owner; devices and choices under `/api/me/` to each account.
 */
import { warnLog } from '../log.ts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { ntfyUrl, SendError, smtpTarget } from '../notify/channels.ts';
import { isPushEndpoint } from '../notify/safe-url.ts';
import { hasSecret, vapidKeys, writeSecret } from '../notify/secrets.ts';
import { createNotifier } from '../notify/service.ts';
import { adoptLegacyDevices, prefsSchema, readPrefs } from '../notify/prefs.ts';
import {
  deviceId,
  deviceSchema,
  MAX_DEVICES,
  readSettings,
  SETTINGS_KEY,
  settingsSchema,
  type NotifySettings,
} from '../notify/settings.ts';

const config = { sessionOnly: true };

/** The timer picks up due retries; a failed or stalled pass is simply repeated. */
const DELIVERY_TICK_MS = 15_000;
const DAY_MS = 86_400_000;
/** Only the owner sees the delivery overview and may retry (it can resend messages). */
const ownerConfig = { sessionOnly: true, ownerOnly: true };

const notifiers = new WeakMap<AppContext, ReturnType<typeof createNotifier>>();

/** The notifier of an app, e.g. to wait until everything was sent. */
export const notifierOf = (ctx: AppContext) => notifiers.get(ctx)!;

const secret = z.string().max(500).optional();
const updateSchema = z.object({
  ...settingsSchema.shape,
  /** Without the field the chosen language stays. */
  language: z.enum(['de', 'en']).optional(),
  /** New access token for ntfy; `""` removes it, without the field it stays. */
  ntfy_token: secret,
  email_password: secret,
});

const subscribeSchema = z.object({
  subscription: z.object({
    endpoint: deviceSchema.shape.endpoint,
    keys: z.object({ p256dh: deviceSchema.shape.p256dh, auth: deviceSchema.shape.auth }),
  }),
  label: deviceSchema.shape.label,
});

const notifications: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const notifier = createNotifier(ctx, warnLog(app.log));
  notifiers.set(ctx, notifier);
  let inflight: Promise<unknown> = Promise.resolve();
  const pass = () => {
    inflight = notifier.processDue().catch((err: unknown) => {
      app.log.warn({ err }, 'Benachrichtigungen: Durchlauf fehlgeschlagen.');
    });
  };
  const timer = setInterval(pass, DELIVERY_TICK_MS);
  timer.unref();
  // After a restart the rows left in the log are continued right away.
  app.addHook('onReady', async () => {
    adoptLegacyDevices(ctx);
    pass();
  });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    notifier.stop();
    await inflight;
    await notifier.idle();
  });

  /** The address a stored ntfy token belongs to; `null` while the address is not usable. */
  const ntfyTarget = (url: string) => {
    try {
      return ntfyUrl(url);
    } catch {
      return null;
    }
  };

  const userOf = (request: FastifyRequest): string => {
    if (request.auth?.kind !== 'session') throw notFound();
    return request.auth.user.id;
  };

  const devicesOf = (userId: string) =>
    ctx.repos.pushDevices.listByUser(userId).map((device) => ({
      id: deviceId(device.endpoint),
      label: device.label,
      created_at: device.created_at,
    }));

  const view = (userId: string) => {
    const settings = readSettings(ctx);
    const target = ntfyTarget(settings.ntfy.url);
    return {
      ...settings,
      has_ntfy_token: target !== null && hasSecret(ctx, 'ntfy', target),
      has_email_password: hasSecret(ctx, 'smtp', smtpTarget(settings.email)),
      public_url: ctx.config.publicUrl,
      push: { devices: devicesOf(userId) },
    };
  };

  app.get('/api/notifications', { config }, async (request) => view(userOf(request)));

  app.put('/api/notifications', { config }, async (request) => {
    const { ntfy_token, email_password, ...settings } = parse(updateSchema, request.body);
    const current = readSettings(ctx);
    const next: NotifySettings = { ...settings, language: settings.language ?? current.language };

    let target: string | null = null;
    if (next.ntfy.enabled || ntfy_token) {
      try {
        target = ntfyUrl(next.ntfy.url);
      } catch (error) {
        if (!(error instanceof SendError)) throw error;
        throw new AppError(400, 'notifications.invalid_url', error.message);
      }
      next.ntfy.url = target;
    }
    if (next.ntfy.enabled && !next.ntfy.topic) {
      throw new AppError(400, 'notifications.no_topic', 'Für ntfy fehlt das Thema.');
    }
    const mail = next.email;
    if (mail.enabled && (!mail.host || !mail.from || !mail.to)) {
      throw new AppError(
        400,
        'notifications.email_incomplete',
        'Für E-Mail fehlen Server, Absender oder Empfänger.',
      );
    }
    // A stored secret never moves to another server by itself.
    const oldNtfy = ntfyTarget(current.ntfy.url);
    const movedNtfy =
      next.ntfy.enabled &&
      target !== oldNtfy &&
      ntfy_token === undefined &&
      oldNtfy !== null &&
      hasSecret(ctx, 'ntfy', oldNtfy);
    const movedMail =
      mail.enabled &&
      smtpTarget(mail) !== smtpTarget(current.email) &&
      email_password === undefined &&
      hasSecret(ctx, 'smtp', smtpTarget(current.email));
    if (movedNtfy || movedMail) {
      throw new AppError(
        400,
        'notifications.secret_needed',
        'Für einen neuen Server müssen Token bzw. Passwort neu eingegeben werden.',
      );
    }

    const actor = actorOf(request);
    if (ntfy_token !== undefined) writeSecret(ctx, 'ntfy', target ?? '', ntfy_token, actor);
    writeSecret(ctx, 'smtp', smtpTarget(mail), email_password, actor);
    ctx.repos.settings.setValue(SETTINGS_KEY, next);
    ctx.repos.auditLog.create({
      actor,
      action: 'notifications.settings_updated',
      target: null,
      details: { events: next.events, ntfy: next.ntfy.enabled, email: mail.enabled },
    });
    return view(userOf(request));
  });

  // `/api/notifications/push…` is the former address of the own devices and stays for old clients.
  for (const base of ['/api/notifications/push', '/api/me/notifications/push']) {
    const limited = { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } };

    // Its own call: viewing the settings must not create keys.
    app.post(`${base}/key`, { config }, async () => ({ public_key: vapidKeys(ctx).publicKey }));

    app.post(base, { config: limited }, async (request) => {
      const user_id = userOf(request);
      const { subscription, label } = parse(subscribeSchema, request.body);
      const { endpoint, keys } = subscription;
      if (!(await isPushEndpoint(endpoint, ctx.lookup))) {
        throw new AppError(
          400,
          'notifications.invalid_endpoint',
          'Die Adresse des Push-Dienstes ist nicht zulässig.',
        );
      }
      ctx.db.$client.transaction(() => {
        const known = ctx.repos.pushDevices.byEndpoint(endpoint);
        if (
          known?.user_id !== user_id &&
          ctx.repos.pushDevices.listByUser(user_id).length >= MAX_DEVICES
        ) {
          throw new AppError(409, 'notifications.too_many_devices', 'Zu viele Geräte angemeldet.');
        }
        const values = { user_id, endpoint, ...keys, label };
        if (known) ctx.repos.pushDevices.update(known.id, values);
        else ctx.repos.pushDevices.create(values);
      })();
      const id = deviceId(endpoint);
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'notifications.device_added',
        target: id,
        details: { label },
      });
      return { id };
    });

    app.delete<{ Params: { id: string } }>(`${base}/:id`, { config }, async (request) => {
      const userId = userOf(request);
      // Only own devices: a foreign id is as unknown as a wrong one.
      const device = ctx.repos.pushDevices
        .listByUser(userId)
        .find((d) => deviceId(d.endpoint) === request.params.id);
      if (!device) throw notFound();
      ctx.repos.pushDevices.delete(device.id);
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'notifications.device_removed',
        target: request.params.id,
        details: {},
      });
      return { ok: true };
    });
  }

  const mine = (userId: string) => ({
    ...readPrefs(ctx, userId),
    push: { devices: devicesOf(userId) },
  });

  app.get('/api/me/notifications', { config }, async (request) => mine(userOf(request)));

  app.put('/api/me/notifications', { config }, async (request) => {
    const userId = userOf(request);
    const prefs = parse(prefsSchema, request.body);
    ctx.repos.notificationPrefs.set(userId, prefs);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'notifications.preferences_updated',
      target: userId,
      details: { scope: prefs.scope, events: prefs.events },
    });
    return mine(userId);
  });

  /** Counts of the last 24 hours and the newest problems: fixed codes only, no content. */
  app.get('/api/notifications/deliveries', { config: ownerConfig }, async () => {
    const repo = ctx.repos.notificationDeliveries;
    const counts = repo.countsSince(new Date(Date.now() - DAY_MS).toISOString());
    return {
      last_24h: counts,
      problems: repo.recentProblems(10).map((row) => ({
        id: row.id,
        created_at: row.created_at,
        channel: row.channel,
        event_kind: row.event_kind,
        status: row.status,
        attempts: row.attempts,
        error_code: row.last_error_code,
      })),
    };
  });

  app.post<{ Params: { id: string } }>(
    '/api/notifications/deliveries/:id/retry',
    { config: { ...ownerConfig, rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request) => {
      const row = ctx.repos.notificationDeliveries.get(request.params.id);
      if (!row) throw notFound();
      if (row.status !== 'dead' && row.status !== 'failed') {
        throw new AppError(
          409,
          'notifications.not_retryable',
          'Nur nicht zugestellte Nachrichten lassen sich erneut versuchen.',
        );
      }
      notifier.retry(row.id);
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'notification.retried',
        target: row.id,
        details: { channel: row.channel, event_kind: row.event_kind },
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/notifications/test',
    { config: { sessionOnly: true, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => ({ results: await notifier.test(userOf(request)) }),
  );
};

export default notifications;
