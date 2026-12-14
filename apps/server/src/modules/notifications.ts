/**
 * Notification settings and the sending service (AP 3.5). Everything needs a browser session: a
 * token, least of all one an agent can reach, must not redirect notifications.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { ntfyUrl, SendError, smtpTarget } from '../notify/channels.ts';
import { isPushEndpoint } from '../notify/safe-url.ts';
import { hasSecret, vapidKeys, writeSecret } from '../notify/secrets.ts';
import { createNotifier } from '../notify/service.ts';
import {
  deviceId,
  deviceSchema,
  MAX_DEVICES,
  readDevices,
  readSettings,
  SETTINGS_KEY,
  settingsSchema,
  writeDevices,
  type NotifySettings,
} from '../notify/settings.ts';

const config = { sessionOnly: true };

const notifiers = new WeakMap<AppContext, ReturnType<typeof createNotifier>>();

/** The notifier of an app, e.g. to wait until everything was sent. */
export const notifierOf = (ctx: AppContext) => notifiers.get(ctx)!;

const secret = z.string().max(500).optional();
const updateSchema = z.object({
  ...settingsSchema.shape,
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
  const notifier = createNotifier(ctx, (message) => app.log.warn(message));
  notifiers.set(ctx, notifier);
  app.addHook('preClose', async () => {
    notifier.stop();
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

  const view = () => {
    const settings = readSettings(ctx);
    const target = ntfyTarget(settings.ntfy.url);
    return {
      ...settings,
      has_ntfy_token: target !== null && hasSecret(ctx, 'ntfy', target),
      has_email_password: hasSecret(ctx, 'smtp', smtpTarget(settings.email)),
      public_url: ctx.config.publicUrl,
      push: {
        devices: readDevices(ctx).map((device) => ({
          id: deviceId(device.endpoint),
          label: device.label,
          created_at: device.created_at,
        })),
      },
    };
  };

  app.get('/api/notifications', { config }, async () => view());

  app.put('/api/notifications', { config }, async (request) => {
    const { ntfy_token, email_password, ...settings } = parse(updateSchema, request.body);
    const current = readSettings(ctx);
    const next: NotifySettings = settings;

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
    return view();
  });

  // Its own call: viewing the settings must not create keys.
  app.post('/api/notifications/push/key', { config }, async () => ({
    public_key: vapidKeys(ctx).publicKey,
  }));

  app.post('/api/notifications/push', { config }, async (request) => {
    const { subscription, label } = parse(subscribeSchema, request.body);
    if (!(await isPushEndpoint(subscription.endpoint, ctx.lookup))) {
      throw new AppError(
        400,
        'notifications.invalid_endpoint',
        'Die Adresse des Push-Dienstes ist nicht zulässig.',
      );
    }
    const others = readDevices(ctx).filter((d) => d.endpoint !== subscription.endpoint);
    if (others.length >= MAX_DEVICES) {
      throw new AppError(409, 'notifications.too_many_devices', 'Zu viele Geräte angemeldet.');
    }
    writeDevices(ctx, [
      ...others,
      {
        endpoint: subscription.endpoint,
        ...subscription.keys,
        label,
        created_at: new Date().toISOString(),
      },
    ]);
    const id = deviceId(subscription.endpoint);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'notifications.device_added',
      target: id,
      details: { label },
    });
    return { id };
  });

  app.delete<{ Params: { id: string } }>(
    '/api/notifications/push/:id',
    { config },
    async (request) => {
      const devices = readDevices(ctx);
      const rest = devices.filter((d) => deviceId(d.endpoint) !== request.params.id);
      if (rest.length === devices.length) throw notFound();
      writeDevices(ctx, rest);
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'notifications.device_removed',
        target: request.params.id,
        details: {},
      });
      return { ok: true };
    },
  );

  app.post(
    '/api/notifications/test',
    { config: { sessionOnly: true, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async () => ({ results: await notifier.test() }),
  );
};

export default notifications;
