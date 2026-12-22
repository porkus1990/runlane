import { idSchema } from '@werkbank/shared';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { digest, invalid, unavailable, type Client } from './http.ts';

export const snowflake = z.string().regex(/^[1-9][0-9]{16,19}$/);
export const discordTarget = z.strictObject({
  project: idSchema,
  guild: snowflake,
  channel: snowflake,
});
export const discordConfig = discordTarget.extend({ replies: z.boolean() });
export const discordToken = z
  .string()
  .trim()
  .min(8)
  .max(4096)
  .regex(/^[A-Za-z0-9._-]+$/);

const bits = z
  .string()
  .regex(/^[0-9]{1,40}$/)
  .transform(BigInt);
const user = z.object({ id: snowflake, bot: z.literal(true) });
const member = z.object({
  user: z.object({ id: snowflake }),
  roles: z.array(snowflake),
  communication_disabled_until: z.iso.datetime({ offset: true }).nullable().optional(),
});
const roles = z.array(z.object({ id: snowflake, permissions: bits }));
const channel = z.object({
  id: snowflake,
  guild_id: snowflake,
  type: z.number().int(),
  permission_overwrites: z.array(
    z.object({
      id: snowflake,
      type: z.union([z.literal(0), z.literal(1)]),
      allow: bits,
      deny: bits,
    }),
  ),
});
const thread = z.object({
  id: snowflake,
  guild_id: snowflake,
  parent_id: snowflake,
  type: z.number().int(),
  thread_metadata: z.object({ archived: z.boolean(), locked: z.boolean() }),
});
const threadMember = z.object({ id: snowflake, user_id: snowflake });
const message = z.object({
  id: snowflake,
  channel_id: snowflake,
  author: z.object({ id: snowflake }),
});
const ADMINISTRATOR = 1n << 3n;
const VIEW_CHANNEL = 1n << 10n;
const READ_MESSAGE_HISTORY = 1n << 16n;
const SEND_MESSAGES_IN_THREADS = 1n << 38n;

export const discordDisabled = () =>
  new AppError(
    422,
    'flows.discord_disabled',
    'Antworten für dieses Discord-Ziel sind ausgeschaltet.',
  );
export const discordReadDenied = () =>
  new AppError(403, 'flows.discord_read', 'Discord-Lesezugriff für den Zielthread fehlt.');
export const discordWriteDenied = () =>
  new AppError(403, 'flows.discord_write', 'Discord-Recht zum Antworten im Zielthread fehlt.');
export const discordClosed = () =>
  new AppError(422, 'flows.discord_closed', 'Der Discord-Thread ist archiviert oder gesperrt.');
export const discordConfigInvalid = () =>
  new AppError(422, 'flows.discord_config', 'Das Discord-Ziel ist nicht eingerichtet.');
export const discordTooLong = () =>
  new AppError(
    400,
    'flows.discord_length',
    'Die Discord-Nachricht einschließlich Kartenlink ist zu lang.',
  );

export function boundDiscord(c: Client) {
  if (c.conn.type !== 'discord') throw invalid();
  const { last_check: _lastCheck, ...input } = c.conn.config;
  const bound = discordConfig.safeParse(input);
  if (!bound.success) throw discordConfigInvalid();
  return bound.data;
}

async function get<T>(c: Client, path: string, schema: z.ZodType<T>): Promise<T> {
  const data = schema.safeParse(await c.call(path));
  if (!data.success) throw unavailable();
  return data.data;
}

export async function inspectDiscord(c: Client, threadId: string) {
  if (!snowflake.safeParse(threadId).success) throw invalid();
  const scope = boundDiscord(c);
  const bot = await get(c, '/users/@me', user);
  const guildPath = '/guilds/' + scope.guild;
  const botMember = await get(c, guildPath + '/members/' + bot.id, member);
  const guildRoles = await get(c, guildPath + '/roles', roles);
  const channelPath = '/channels/' + scope.channel;
  const parent = await get(c, channelPath, channel);
  if (
    botMember.user.id !== bot.id ||
    parent.id !== scope.channel ||
    parent.guild_id !== scope.guild ||
    ![0, 5, 15, 16].includes(parent.type)
  )
    throw discordReadDenied();

  const roleIds = new Set([scope.guild, ...botMember.roles]);
  const assigned = guildRoles.filter((role) => roleIds.has(role.id));
  if (
    assigned.length !== roleIds.size ||
    new Set(assigned.map(({ id }) => id)).size !== roleIds.size
  )
    throw discordReadDenied();
  let permissions = assigned.reduce((all, { permissions }) => all | permissions, 0n);
  // Administrator bypasses channel restrictions. Refuse this overprivileged bot.
  if ((permissions & ADMINISTRATOR) !== 0n) throw discordReadDenied();

  const everyone = parent.permission_overwrites.find(
    (item) => item.type === 0 && item.id === scope.guild,
  );
  if (everyone) permissions = (permissions & ~everyone.deny) | everyone.allow;
  const overwrite = parent.permission_overwrites
    .filter((item) => item.type === 0 && item.id !== scope.guild && roleIds.has(item.id))
    .reduce((all, item) => ({ allow: all.allow | item.allow, deny: all.deny | item.deny }), {
      allow: 0n,
      deny: 0n,
    });
  permissions = (permissions & ~overwrite.deny) | overwrite.allow;
  const individual = parent.permission_overwrites.find(
    (item) => item.type === 1 && item.id === bot.id,
  );
  if (individual) permissions = (permissions & ~individual.deny) | individual.allow;

  const readBits = VIEW_CHANNEL | READ_MESSAGE_HISTORY;
  if ((permissions & readBits) !== readBits) throw discordReadDenied();
  const threadPath = '/channels/' + threadId;
  const selected = await get(c, threadPath, thread);
  if (
    selected.id !== threadId ||
    selected.guild_id !== scope.guild ||
    selected.parent_id !== scope.channel ||
    ![10, 11, 12].includes(selected.type)
  )
    throw discordReadDenied();
  if (selected.type === 12) {
    const membership = await get(c, threadPath + '/thread-members/' + bot.id, threadMember);
    if (membership.id !== threadId || membership.user_id !== bot.id) throw discordReadDenied();
  }

  return {
    read: true,
    reply:
      (permissions & SEND_MESSAGES_IN_THREADS) !== 0n &&
      (!botMember.communication_disabled_until ||
        Date.parse(botMember.communication_disabled_until) <= Date.now()),
    archived: selected.thread_metadata.archived,
    locked: selected.thread_metadata.locked,
    enabled: scope.replies,
    bot: bot.id,
  };
}

export async function postDiscord(
  c: Client,
  threadId: string,
  text: string,
  operation: string,
  bot: string,
) {
  const data = message.safeParse(
    await c.call('/channels/' + threadId + '/messages', {
      write: true,
      body: {
        content: text,
        allowed_mentions: { parse: [], replied_user: false },
        flags: 4, // SUPPRESS_EMBEDS
        nonce: digest([operation, c.stamp]).slice(0, 25),
        enforce_nonce: true,
      },
    }),
  );
  // A malformed or mismatched response could follow a successful write.
  if (!data.success || data.data.channel_id !== threadId || data.data.author.id !== bot)
    throw unavailable();
  return data.data.id;
}
