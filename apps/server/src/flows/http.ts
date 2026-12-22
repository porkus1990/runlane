import { selectedEndpoint, selectedTypes } from '../connections/selected.ts';
import { createHash } from 'node:crypto';
import type { Actor } from '@werkbank/shared';
import { DRIVE_SCOPE } from '../connections/google.ts';
import { workspaceConfig } from '../connections/workspace.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';

export const digest = (data: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(data) ?? 'undefined')
    .digest('hex');
export const stale = () =>
  new AppError(409, 'flows.stale', 'Zugriff oder Inhalt geändert. Vorschau erneut laden.');
export const rejected = () =>
  new AppError(
    422,
    'flows.rejected',
    'Versand abgelehnt. Ziel und Schreibrechte beim Dienst prüfen.',
  );
export const invalid = () => new AppError(400, 'flows.invalid', 'Quelle oder Ziel prüfen.');
export const unavailable = () =>
  new AppError(502, 'flows.unavailable', 'Abruf fehlgeschlagen. Berechtigung und Format prüfen.');
export const denied = () => new AppError(403, 'flows.denied', 'Zugriff nicht gestattet.');
export function revision(ctx: AppContext, id: string) {
  const row = ctx.repos.connections.get(id);
  if (!row?.secret_ref) throw notFound();
  const { last_check: _lastCheck, ...scope } = row.config;
  // OAuth rotates refresh tokens. Only an explicit change to the Graph grant
  // (including revocation) invalidates an approved file.
  if (row.type === 'microsoft_graph') return digest([row.id, row.type, scope, row.scopes]);
  return digest([
    row.id,
    row.type,
    row.name,
    scope,
    row.scopes,
    row.secret_ref,
    ctx.repos.secrets.get(row.secret_ref)?.iv,
  ]);
}

export function client(ctx: AppContext, id: string, actor: Actor) {
  const conn = ctx.connections.get(id);
  const stamp = revision(ctx, id);
  const fresh = () => {
    if (stamp !== revision(ctx, id)) throw stale();
  };
  const { email, tenant } = conn.type === 'sentry' ? {} : workspaceConfig(conn.type, conn.config);
  const origins: Record<string, string> = {
    linear: 'https://api.linear.app/graphql',
    jira: 'https://' + tenant + '.atlassian.net/rest/api/3',
    googledrive: 'https://www.googleapis.com/drive/v3',
    google: 'https://www.googleapis.com/drive/v3',
    notion: 'https://api.notion.com/v1',
    sentry: 'https://sentry.io/api/0',
    slack: 'https://slack.com/api',
    teams: 'https://graph.microsoft.com/v1.0',
    discord: 'https://discord.com/api/v10',
  };
  const selected = selectedTypes.includes(conn.type);
  if (!selected && !Object.hasOwn(origins, conn.type)) throw invalid();
  const deadline = AbortSignal.timeout(25000);
  let token: string | undefined;
  async function call(
    path: string,
    opts: {
      body?: unknown;
      write?: boolean;
      docs?: boolean;
      text?: boolean;
      complete?: boolean;
    } = {},
  ): Promise<unknown> {
    fresh();
    if (conn.type === 'sentry' && (opts.write || opts.docs || opts.body || opts.text))
      throw denied();
    const access = { actor, purpose: opts.write ? 'flows.send' : 'flows.read' };
    if (conn.type === 'google' && !conn.scopes.includes(DRIVE_SCOPE)) throw denied();
    token ??=
      conn.type === 'google'
        ? await ctx.connections.googleAccessToken(id, access)
        : ctx.connections.getSecret(id, access);
    fresh();
    const azure = conn.type === 'azure_devops';
    const azureComment =
      azure &&
      conn.config['access'] === 'comments' &&
      opts.write &&
      !!opts.body &&
      /^\/_apis\/wit\/workItems\/[1-9]\d{0,9}\/comments\?api-version=7\.1-preview\.4&format=markdown$/.test(
        path,
      );
    if (selected && (opts.docs || opts.text || (!azureComment && (opts.write || opts.body))))
      throw denied();
    const bound = selected ? selectedEndpoint(conn.type, conn.config, token) : undefined;
    const base = bound?.url ?? origins[conn.type]!;
    const auth =
      conn.type === 'jira'
        ? 'Basic ' + Buffer.from(email + ':' + token).toString('base64')
        : conn.type === 'linear'
          ? token
          : (conn.type === 'discord' ? 'Bot ' : 'Bearer ') + token;
    const headers: Record<string, string> = {
      ...(bound?.headers ?? { Authorization: auth }),
      Accept: opts.text ? 'text/plain' : 'application/json',
    };
    if (conn.type === 'notion') headers['Notion-Version'] = '2022-06-28';
    if (opts.body) headers['Content-Type'] = 'application/json';
    try {
      const response = await ctx.fetcher(
        (opts.docs ? 'https://docs.googleapis.com/v1' : base) + path,
        {
          headers,
          redirect: 'error',
          signal: deadline,
          method: opts.body ? 'POST' : 'GET',
          body: opts.body ? JSON.stringify(opts.body) : undefined,
        },
      );
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (conn.type === 'sentry' || azure) fresh();
        if (azure && response.status === 401)
          throw new AppError(401, 'flows.azure_auth', 'Azure DevOps hat das PAT abgelehnt.');
        if (azure && response.status === 429) {
          const value = response.headers.get('retry-after');
          const retryAfter = value && /^\d{1,8}$/.test(value) ? Number(value) : undefined;
          throw new AppError(429, 'flows.azure_rate', 'Azure DevOps begrenzt die Anfragen.', {
            retryAfter,
          });
        }
        if (azure && !opts.write && response.status === 404) throw notFound();
        if (conn.type === 'sentry' && response.status === 401)
          throw new AppError(401, 'flows.sentry_auth', 'Sentry hat das Lesetoken abgelehnt.');
        if (conn.type === 'sentry' && response.status === 404) throw notFound();
        if (conn.type === 'sentry' && response.status === 429) {
          const value = response.headers.get('retry-after');
          const delay = value && /^\d{1,8}$/.test(value) ? Number(value) : undefined;
          throw new AppError(429, 'flows.sentry_rate', 'Sentry begrenzt die Anfragen.', {
            retryAfter: delay,
          });
        }
        if (conn.type === 'discord' && response.status === 429) {
          const value = response.headers.get('retry-after');
          const delay = value && /^\d{1,8}(?:\.\d{1,3})?$/.test(value) ? Number(value) : undefined;
          throw new AppError(429, 'flows.discord_rate', 'Discord begrenzt die Anfragen.', {
            retryAfter: delay === undefined ? undefined : Math.ceil(delay),
          });
        }
        if (conn.type === 'discord' && response.status === 401)
          throw new AppError(401, 'flows.discord_auth', 'Discord hat das Bot-Token abgelehnt.');
        if (conn.type === 'discord' && !opts.write && [403, 404].includes(response.status))
          throw new AppError(
            403,
            'flows.discord_read',
            'Discord-Lesezugriff für den Zielthread fehlt.',
          );
        if (opts.write && [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(response.status))
          throw rejected();
        if (response.status === 401 || response.status === 403) throw denied();
        throw unavailable();
      }
      if (opts.complete && response.headers.has('x-ms-continuationtoken')) {
        await response.body.cancel();
        throw unavailable();
      }
      const reader = response.body.getReader();
      const parts: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2_000_000) {
          await reader.cancel();
          throw unavailable();
        }
        parts.push(value);
      }
      fresh();
      const text = Buffer.concat(parts).toString('utf8');
      if (opts.text) return text;
      const result = JSON.parse(text);
      if (
        opts.write &&
        conn.type === 'slack' &&
        result?.ok === false &&
        [
          'invalid_auth',
          'not_authed',
          'account_inactive',
          'channel_not_found',
          'no_permission',
          'not_in_channel',
          'missing_scope',
          'token_revoked',
          'token_expired',
          'thread_not_found',
          'is_archived',
          'ratelimited',
        ].includes(result.error)
      )
        throw rejected();
      return result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
  }
  return { call, conn, stamp, tenant, fresh };
}

export type Client = ReturnType<typeof client>;
