/** What the owner configured for notifications, kept in the table `settings`. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../context.ts';

export const SETTINGS_KEY = 'notifications';
export const DEVICES_KEY = 'push_subscriptions';
export const MAX_DEVICES = 20;

export const EVENTS = ['waiting', 'done', 'failed'] as const;
export type NotifyEvent = (typeof EVENTS)[number];

const LOOPBACK = ['localhost', '127.0.0.1', '::1'];

const ntfySchema = z.object({
  enabled: z.boolean(),
  url: z.string().max(300),
  topic: z.union([z.literal(''), z.string().regex(/^[-_A-Za-z0-9]{1,64}$/)]),
});

const mailAddress = z.union([z.literal(''), z.email()]);

const emailSchema = z
  .object({
    enabled: z.boolean(),
    host: z.union([z.literal(''), z.string().regex(/^[A-Za-z0-9.:-]{1,253}$/)]),
    port: z.number().int().min(1).max(65535),
    /** `none` only for a mail server on this machine. */
    security: z.enum(['tls', 'starttls', 'none']),
    user: z.string().max(300),
    from: mailAddress,
    to: mailAddress,
  })
  .refine((v) => v.security !== 'none' || v.host === '' || LOOPBACK.includes(v.host), {
    path: ['security'],
    message: 'Ohne Verschlüsselung nur zu einem Mailserver auf diesem Rechner.',
  });

export const settingsSchema = z.object({
  events: z.object({ waiting: z.boolean(), done: z.boolean(), failed: z.boolean() }),
  ntfy: ntfySchema,
  email: emailSchema,
});
export type NotifySettings = z.infer<typeof settingsSchema>;

const DEFAULTS: NotifySettings = {
  events: { waiting: true, done: true, failed: true },
  ntfy: { enabled: false, url: 'https://ntfy.sh', topic: '' },
  email: { enabled: false, host: '', port: 587, security: 'starttls', user: '', from: '', to: '' },
};

export const deviceSchema = z.object({
  endpoint: z.string().max(2000),
  p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}={0,2}$/),
  auth: z.string().regex(/^[A-Za-z0-9_-]{16,40}={0,2}$/),
  label: z.string().max(100),
  created_at: z.string(),
});
export type Device = z.infer<typeof deviceSchema>;

export const deviceId = (endpoint: string): string =>
  createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

export function readSettings(ctx: AppContext): NotifySettings {
  const stored = ctx.repos.settings.findByKey(SETTINGS_KEY)?.value;
  const parsed = settingsSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULTS;
}

export function readDevices(ctx: AppContext): Device[] {
  const parsed = z.array(deviceSchema).safeParse(ctx.repos.settings.findByKey(DEVICES_KEY)?.value);
  return parsed.success ? parsed.data : [];
}

export const writeDevices = (ctx: AppContext, devices: Device[]): void => {
  ctx.repos.settings.setValue(DEVICES_KEY, devices.slice(-MAX_DEVICES));
};
