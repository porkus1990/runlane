/**
 * The secrets of the channels live in the vault, as connections of their own types. A secret is
 * bound to the server it was entered for (`config.for`), so it is never sent anywhere else.
 */
import webpush from 'web-push';
import type { Actor } from '@werkbank/shared';
import type { AppContext } from '../context.ts';

type Channel = 'ntfy' | 'smtp';

const find = (ctx: AppContext, type: string) => ctx.connections.list(type)[0];

export function hasSecret(ctx: AppContext, type: Channel, target: string): boolean {
  return find(ctx, type)?.config['for'] === target;
}

export function readSecret(ctx: AppContext, type: Channel, target: string): string | null {
  const connection = find(ctx, type);
  if (!connection || connection.config['for'] !== target) return null;
  return ctx.connections.getSecret(connection.id, { actor: 'system', purpose: 'notify.send' });
}

/** `undefined` keeps the stored secret, an empty string removes it. */
export function writeSecret(
  ctx: AppContext,
  type: Channel,
  target: string,
  secret: string | undefined,
  actor: Actor,
): void {
  if (secret === undefined) return;
  const connection = find(ctx, type);
  if (connection) ctx.connections.delete(connection.id, actor);
  if (secret) {
    ctx.connections.create(
      { type, name: `Benachrichtigungen (${type})`, config: { for: target }, secret },
      actor,
    );
  }
}

/** The VAPID key pair of this installation (RFC 8292), created on first use. */
export function vapidKeys(ctx: AppContext): { id: string; publicKey: string } {
  const connection = find(ctx, 'webpush');
  const stored = connection?.config['public_key'];
  if (connection && typeof stored === 'string') return { id: connection.id, publicKey: stored };
  if (connection) ctx.connections.delete(connection.id, 'system');
  const { publicKey, privateKey } = webpush.generateVAPIDKeys();
  const created = ctx.connections.create(
    {
      type: 'webpush',
      name: 'Web-Push',
      config: { public_key: publicKey },
      secret: privateKey,
    },
    'system',
  );
  return { id: created.id, publicKey };
}
