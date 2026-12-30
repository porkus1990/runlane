/** What one account wants to hear about over Web Push, and its devices. */
import { z } from 'zod';
import { schema } from '@runlane/db';
import type { AppContext } from '../context.ts';
import { DEVICES_KEY, deviceSchema, readSettings } from './settings.ts';

export const prefsSchema = z.strictObject({
  scope: z.enum(schema.NOTIFICATION_SCOPES),
  events: z.strictObject({
    waiting: z.boolean(),
    done: z.boolean(),
    failed: z.boolean(),
    daily: z.boolean().optional(),
    quiet: z
      .strictObject({
        from: z.number().int().min(0).max(23),
        until: z.number().int().min(0).max(23),
      })
      .refine((v) => v.from !== v.until)
      .optional(),
  }),
});
export const personalNotificationSchema = prefsSchema.extend({
  push: z.object({
    devices: z.array(z.object({ id: z.string(), label: z.string(), created_at: z.string() })),
  }),
});
export type NotifyPrefs = z.infer<typeof prefsSchema>;

/**
 * Saved choice, or the default of the role: the owner hears about every project (as before
 * members had devices of their own), a member about their own cards. Without a choice of their
 * own the events follow the settings of the instance.
 */
export function readPrefs(ctx: AppContext, userId: string): NotifyPrefs {
  const row = ctx.repos.notificationPrefs.findByUser(userId);
  const stored = row && prefsSchema.safeParse({ scope: row.scope, events: row.events });
  if (stored?.success) return stored.data;
  return {
    scope: ctx.repos.users.get(userId)?.role === 'owner' ? 'all' : 'mine',
    events: readSettings(ctx).events,
  };
}

/** Not removed and not locked. */
export function isActiveAccount(ctx: AppContext, userId: string): boolean {
  const user = ctx.repos.users.get(userId);
  return !!user && !user.deleted_at && !ctx.repos.access.identity(userId)?.disabled;
}

/** The owner of an installation from before devices belonged to accounts. */
export function firstOwner(ctx: AppContext): string | undefined {
  return ctx.repos.users
    .list()
    .filter((user) => user.role === 'owner' && isActiveAccount(ctx, user.id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))[0]?.id;
}

/**
 * Moves the devices of the former instance setting to the oldest active owner and removes the
 * setting. Safe to repeat; without an owner the setting stays for the next start.
 */
export function adoptLegacyDevices(ctx: AppContext): void {
  const stored = ctx.repos.settings.findByKey(DEVICES_KEY);
  if (!stored) return;
  const owner = firstOwner(ctx);
  if (!owner) return;
  const devices = z.array(deviceSchema).safeParse(stored.value);
  ctx.db.$client.transaction(() => {
    for (const device of devices.success ? devices.data : []) {
      if (ctx.repos.pushDevices.byEndpoint(device.endpoint)) continue;
      ctx.repos.pushDevices.create({ ...device, user_id: owner });
    }
    ctx.repos.settings.delete(stored.id);
  })();
}
