import { stripeSecret, selectedTypes } from './selected.ts';
import { checkWorkspace, workspaceConfig, workspaceTypes } from './workspace.ts';
import { storedSentryTarget } from './sentry.ts';
/**
 * Connections and their secrets, available as `app.ctx.connections`. Other parts of the server
 * (GitHub adapter, run service) get a secret with `getSecret` and never touch the vault directly.
 */
import type { DatabaseHandle, Repositories } from '@runlane/db';
import { parseBaseUrl } from '@runlane/providers';
import type { Actor, Connection, PublicConnection, Redactor } from '@runlane/shared';
import { GRAPH_CONNECTION_TYPE } from '@runlane/shared';
import { AppError, notFound } from '../errors.ts';
import { MAX_SCOPE_PROJECTS } from '../runs/key-scope.ts';
import { maskSecret } from '../vault/mask.ts';
import type { Vault } from '../vault/vault.ts';
import { checkModels } from './check-models.ts';
import { checkGitea } from './check-gitea.ts';
import { checkGithub } from './check-github.ts';
import { checkGitlab } from './check-gitlab.ts';
import {
  checkGoogle,
  encodeGoogleSecret,
  exchangeCode,
  parseGoogleSecret,
  refreshAccessToken,
  type GoogleSecret,
} from './google.ts';
import type { CheckResult } from './types.ts';
import { graphService } from './graph-service.ts';

export interface SecretAccess {
  /** Who needs the secret: `user:<id>`, `agent:<run id>` or `system`. */
  actor: Actor;
  /** Why, for the audit log, e.g. `git.push`. */
  purpose: string;
}

export interface ConnectionInput {
  type: string;
  name: string;
  config: Record<string, unknown>;
  secret?: string | undefined;
}

export interface ConnectionService extends ReturnType<typeof graphService> {
  list(type?: string): PublicConnection[];
  get(id: string): PublicConnection;
  create(input: ConnectionInput, actor: Actor): PublicConnection;
  update(id: string, patch: Partial<Omit<ConnectionInput, 'type'>>, actor: Actor): PublicConnection;
  delete(id: string, actor: Actor): void;
  check(id: string, actor: Actor): Promise<{ connection: PublicConnection; result: CheckResult }>;
  /** Plain text of the connection's secret. Every call is written to the audit log. */
  getSecret(id: string, access: SecretAccess): string;
  /** Turns the code of the consent screen into a stored refresh token (type `google`). */
  connectGoogle(
    id: string,
    grant: { code: string; verifier: string; redirectUri: string },
    actor: Actor,
  ): Promise<{ connection: PublicConnection; scopes: string[] }>;
  /** A fresh access token of a connected `google` connection. It is never stored. */
  googleAccessToken(id: string, access: SecretAccess, verifyScopes?: boolean): Promise<string>;
  /** Decrypts everything once, so that the redactor knows all stored values. */
  registerSecrets(): { failed: number };
}

export interface ConnectionServiceOptions {
  db: DatabaseHandle;
  repos: Repositories;
  vault: Vault;
  redactor: Redactor;
  fetcher: typeof fetch;
  graphEnabled?: boolean;
}

const REPOSITORY = /^(?!\.)[A-Za-z0-9_.-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

/** Base address and, for the check, one repository (GitLab groups may be nested). */
function cleanHosted({ base_url, repository, ...rest }: Record<string, unknown>) {
  let base: string;
  try {
    base = parseBaseUrl(base_url);
  } catch (error) {
    throw new AppError(400, 'connections.invalid_base_url', (error as Error).message);
  }
  const valid =
    typeof repository === 'string' &&
    repository.includes('/') &&
    repository.split('/').every((part) => /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(part));
  if (repository !== undefined && repository !== '' && !valid) {
    throw new AppError(
      400,
      'connections.invalid_repository',
      'Das Repository muss als „besitzer/name“ angegeben werden.',
    );
  }
  return { ...rest, base_url: base, ...(repository ? { repository } : {}) };
}

/** Values that belong to the server are dropped from user input. */
function cleanConfig(type: string, input: Record<string, unknown>): Record<string, unknown> {
  if (workspaceTypes.includes(type)) return workspaceConfig(type, input);
  const { last_check: _lastCheck, ...raw } = input;
  const config = cleanRunScope(raw);
  if (type === 'google') {
    const clientId = config['client_id'];
    return { client_id: typeof clientId === 'string' ? clientId.trim() : '' };
  }
  if (type === 'gitea' || type === 'gitlab') return cleanHosted(config);
  if (type !== 'github') return config;
  const { repository, create_repos, ...rest } = config;
  if (repository !== undefined && repository !== '') {
    if (typeof repository !== 'string' || !REPOSITORY.test(repository)) {
      throw new AppError(
        400,
        'connections.invalid_repository',
        'Das Repository muss als „besitzer/name“ angegeben werden.',
      );
    }
  }
  return {
    ...rest,
    ...(repository ? { repository } : {}),
    ...(create_repos === true ? { create_repos: true } : {}),
  };
}

const RUN_SCOPES = ['all', 'none', 'projects'];

/** `use_for_runs` and `run_projects` (HW-3): known values only, a bounded list of project ids. */
function cleanRunScope(input: Record<string, unknown>): Record<string, unknown> {
  const { use_for_runs: use, run_projects: projects, ...rest } = input;
  if (use === undefined && projects === undefined) return rest;
  if (use !== undefined && (typeof use !== 'string' || !RUN_SCOPES.includes(use))) {
    throw new AppError(
      400,
      'connections.invalid_run_scope',
      'Die Reichweite für Läufe ist ungültig.',
    );
  }
  if (use !== 'projects') return use === undefined ? rest : { ...rest, use_for_runs: use };
  const list: unknown = projects;
  if (
    !Array.isArray(list) ||
    list.length > MAX_SCOPE_PROJECTS ||
    list.some((id) => typeof id !== 'string' || id.length < 1 || id.length > 64)
  ) {
    throw new AppError(
      400,
      'connections.invalid_run_scope',
      'Die Reichweite für Läufe ist ungültig.',
    );
  }
  return { ...rest, use_for_runs: use, run_projects: [...new Set(list as string[])] };
}

/** Changing only who may use the secret does not invalidate the last check. */
function onlyRunScope(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const strip = ({ use_for_runs: _u, run_projects: _p, last_check: _l, ...rest }: typeof a) => rest;
  const sorted = (o: Record<string, unknown>) => JSON.stringify(Object.entries(o).sort());
  return sorted(strip(a)) === sorted(strip(b));
}

function assertStorable(type: string, secret: string | undefined): void {
  if (type === GRAPH_CONNECTION_TYPE) throw notFound();
  if (type === 'stripe' && secret !== undefined) stripeSecret(secret);
  // DECISIONS.md D-08: claude.ai subscription tokens are never stored.
  if (type === 'claude-oauth' || /^sk-ant-o(at|rt)/.test(secret ?? '')) {
    throw new AppError(
      400,
      'connections.claude_token',
      'Abo-Token von claude.ai speichert Runlane nicht. Nutze einen API-Schlüssel oder melde Claude Code auf dem Runner an.',
    );
  }
}

export function createConnectionService({
  db,
  repos,
  vault,
  redactor,
  fetcher,
  graphEnabled,
}: ConnectionServiceOptions): ConnectionService {
  const audit = (
    actor: Actor,
    action: string,
    target: string,
    details: Record<string, unknown> = {},
  ) => repos.auditLog.create({ actor, action, target, details });

  const find = (id: string): Connection => {
    const connection = repos.connections.get(id);
    if (!connection) throw notFound();
    return connection;
  };

  // The vault replaces a secret in place. Its reference and even the timestamp
  // can be unchanged after rotation. Re-read the stored revision after network I/O.
  const revision = (row: Connection) => {
    const version = row.secret_ref ? repos.secrets.get(row.secret_ref)?.iv : undefined;
    const config = JSON.stringify(row.config);
    return () => {
      const current = find(row.id);
      if (
        row.secret_ref !== current.secret_ref ||
        (current.secret_ref && repos.secrets.get(current.secret_ref)?.iv !== version) ||
        JSON.stringify(current.config) !== config ||
        current.last_checked_at !== row.last_checked_at ||
        current.status !== row.status
      )
        throw new AppError(409, 'connections.changed', 'Verbindung geändert. Bitte erneut prüfen.');
      return current;
    };
  };

  const reveal = (secretRef: string): string => {
    try {
      return vault.reveal(secretRef);
    } catch {
      throw new AppError(
        500,
        'connections.decrypt_failed',
        'Das Geheimnis lässt sich nicht entschlüsseln. Stimmt der Tresor-Schlüssel?',
      );
    }
  };

  /** Also tells the redactor the parts that are hidden inside the JSON value. */
  const googleSecret = (value: string): GoogleSecret => {
    const secret = parseGoogleSecret(value);
    redactor.addSecret(secret.client_secret);
    if (secret.refresh_token) redactor.addSecret(secret.refresh_token);
    return secret;
  };

  const clientIdOf = (connection: Connection): string => {
    const clientId = connection.config['client_id'];
    if (typeof clientId !== 'string' || !clientId) {
      throw new AppError(409, 'google.no_client_id', 'Für diese Verbindung fehlt die Client-ID.');
    }
    return clientId;
  };

  const toPublic = ({ secret_ref, ...connection }: Connection): PublicConnection => {
    let hint: string | null = null;
    // A Google secret is structured; a masked piece of it would say nothing.
    if (
      secret_ref &&
      !selectedTypes.includes(connection.type) &&
      ![
        GRAPH_CONNECTION_TYPE,
        'google',
        'github_app',
        'automation_webhook',
        'slack',
        'teams',
        'discord',
      ].includes(connection.type)
    ) {
      try {
        hint = maskSecret(vault.reveal(secret_ref));
      } catch {
        hint = null; // the check reports the reason
      }
    }
    return { ...connection, secret_hint: hint };
  };

  const secretOf = (id: string, { actor, purpose }: SecretAccess): string => {
    const connection = find(id);
    if (connection.type === GRAPH_CONNECTION_TYPE) throw notFound();
    if (!connection.secret_ref) {
      throw new AppError(409, 'connections.no_secret', 'Für diese Verbindung fehlt das Geheimnis.');
    }
    const value = reveal(connection.secret_ref);
    audit(actor, 'secret.used', id, { purpose });
    return value;
  };

  return {
    ...graphService({ db, repos, vault, redactor, fetcher, graphEnabled: graphEnabled === true }),
    list: (type) =>
      (type ? repos.connections.listByType(type) : repos.connections.list()).map(toPublic),
    get: (id) => toPublic(find(id)),

    create({ type, name, config, secret }, actor) {
      assertStorable(type, secret);
      const cleaned = cleanConfig(type, config);
      if (type === 'sentry' && repos.projects.get(String(cleaned['project']))?.archived !== false)
        throw notFound();
      const created = db.transaction(() => {
        const secret_ref = secret ? vault.store(secret) : null;
        const row = repos.connections.create({ type, name, config: cleaned, secret_ref });
        audit(actor, 'connection.created', row.id, { type, name });
        if (secret_ref) audit(actor, 'secret.created', row.id);
        return row;
      });
      return toPublic(created);
    },

    update(id, { name, config, secret }, actor) {
      const current = find(id);
      assertStorable(current.type, secret);
      const cleaned = config === undefined ? undefined : cleanConfig(current.type, config);
      if (
        current.type === 'sentry' &&
        cleaned &&
        repos.projects.get(String(cleaned['project']))?.archived !== false
      )
        throw notFound();
      // The stored token belongs to the old server and must not be sent to a new one.
      if (
        (current.type === 'gitea' || current.type === 'gitlab') &&
        cleaned &&
        secret === undefined &&
        current.secret_ref &&
        cleaned['base_url'] !== current.config['base_url']
      ) {
        throw new AppError(
          400,
          'connections.base_url_needs_secret',
          'Für eine neue Server-Adresse muss auch das Token neu eingegeben werden.',
        );
      }
      if (
        (current.type === 'jira' || current.type === 'n8n') &&
        cleaned &&
        secret === undefined &&
        current.secret_ref &&
        (cleaned['tenant'] !== current.config['tenant'] ||
          (current.type === 'jira' && cleaned['email'] !== current.config['email']))
      ) {
        throw new AppError(
          400,
          'connections.target_needs_secret',
          'Gib für das neue Ziel den Zugangsschlüssel erneut ein.',
        );
      }
      if (
        (selectedTypes.includes(current.type) || current.type === 'sentry') &&
        cleaned &&
        secret === undefined &&
        current.secret_ref &&
        JSON.stringify(cleaned) !==
          JSON.stringify(
            current.type === 'sentry'
              ? storedSentryTarget(current.config)
              : workspaceConfig(current.type, current.config),
          )
      ) {
        throw new AppError(
          400,
          'connections.target_needs_secret',
          'Gib für das neue Ziel den Zugangsschlüssel erneut ein.',
        );
      }
      // A new token or other settings make the last check meaningless.
      const stale =
        secret !== undefined ||
        (config !== undefined && !onlyRunScope(cleanConfig(current.type, config), current.config));
      const updated = db.transaction(() => {
        let secret_ref = current.secret_ref;
        if (secret !== undefined) {
          if (secret_ref) vault.replace(secret_ref, secret);
          else secret_ref = vault.store(secret);
          audit(actor, 'secret.replaced', id);
        }
        const nextConfig = cleaned ?? { ...current.config };
        if (stale) delete nextConfig['last_check'];
        const row = repos.connections.update(id, {
          ...(name === undefined ? {} : { name }),
          config: nextConfig,
          secret_ref,
          ...(stale ? { status: 'unchecked' as const, scopes: [], last_checked_at: null } : {}),
        })!;
        audit(actor, 'connection.updated', id);
        return row;
      });
      return toPublic(updated);
    },

    delete(id, actor) {
      const current = find(id);
      if (current.type === GRAPH_CONNECTION_TYPE) throw notFound();
      db.transaction(() => {
        repos.connections.delete(id);
        if (current.secret_ref) {
          vault.delete(current.secret_ref);
          audit(actor, 'secret.deleted', id);
        }
        audit(actor, 'connection.deleted', id, { type: current.type, name: current.name });
      });
    },

    async check(id, actor) {
      const initial = find(id);
      const unchanged = revision(initial);
      const { type, config, scopes } = initial;
      if (type === 'sentry') {
        const target = storedSentryTarget(config);
        if (target && repos.projects.get(target.project)?.archived !== false) throw notFound();
      }
      if (
        !workspaceTypes.includes(type) &&
        !['github', 'gitea', 'gitlab', 'anthropic', 'openai', 'google'].includes(type)
      ) {
        throw new AppError(
          400,
          'connections.no_check',
          'Für diesen Verbindungstyp gibt es noch keine Prüfung.',
        );
      }
      const secret = secretOf(id, { actor, purpose: 'connection.check' });
      const repository =
        typeof config['repository'] === 'string' ? { repository: config['repository'] } : {};
      let outcome: CheckResult;
      if (workspaceTypes.includes(type))
        outcome = await checkWorkspace(type, secret, config, fetcher);
      else if (type === 'google') {
        outcome = await checkGoogle(googleSecret(secret), clientIdOf(find(id)), scopes, fetcher);
      } else if (type === 'github') {
        const options = { ...repository, createRepos: config['create_repos'] === true };
        outcome = await checkGithub(secret, options, fetcher);
      } else if (type === 'gitea' || type === 'gitlab') {
        const check = type === 'gitea' ? checkGitea : checkGitlab;
        // Checked again: the config may come from before the validation existed.
        const baseUrl = String(cleanConfig(type, config)['base_url']);
        outcome = await check(secret, { baseUrl, ...repository }, fetcher);
      } else
        outcome = await checkModels(type === 'openai' ? 'openai' : 'anthropic', secret, fetcher);
      // The repository name and similar come from the foreign service.
      const checked = redactor.redactDeep(outcome);
      const current = unchanged();
      const row = repos.connections.update(id, {
        status: checked.code === 'ok' ? 'ok' : 'error',
        scopes: checked.scopes,
        last_checked_at: new Date().toISOString(),
        config: { ...current.config, last_check: checked },
      })!;
      audit(actor, 'connection.checked', id, { code: checked.code });
      return { connection: toPublic(row), result: checked };
    },

    getSecret: secretOf,

    async connectGoogle(id, { code, verifier, redirectUri }, actor) {
      const connection = find(id);
      const unchanged = revision(connection);
      const secret = googleSecret(secretOf(id, { actor, purpose: 'google.connect' }));
      const tokens = await exchangeCode(
        {
          clientId: clientIdOf(connection),
          clientSecret: secret.client_secret,
          code,
          verifier,
          redirectUri,
        },
        fetcher,
      );
      redactor.addSecret(tokens.access_token);
      if (!tokens.refresh_token) {
        throw new AppError(502, 'google.failed', 'Google hat kein Refresh-Token geliefert.');
      }
      redactor.addSecret(tokens.refresh_token);
      const scopes = tokens.scope?.split(' ').filter(Boolean) ?? [];
      const current = unchanged();
      if (!current.secret_ref || current.type !== 'google') throw notFound();
      const stored = encodeGoogleSecret({
        client_secret: secret.client_secret,
        refresh_token: tokens.refresh_token,
      });
      const row = db.transaction(() => {
        vault.replace(current.secret_ref!, stored);
        const { last_check: _lastCheck, ...config } = current.config;
        const updated = repos.connections.update(id, {
          config,
          status: 'ok',
          scopes,
          last_checked_at: new Date().toISOString(),
        })!;
        audit(actor, 'connection.authorized', id, { scopes });
        return updated;
      });
      return { connection: toPublic(row), scopes };
    },

    async googleAccessToken(id, access, verifyScopes) {
      const connection = find(id);
      const unchanged = revision(connection);
      const secret = googleSecret(secretOf(id, access));
      if (connection.type !== 'google' || !secret.refresh_token) {
        throw new AppError(409, 'google.not_connected', 'Google ist noch nicht verbunden.');
      }
      try {
        const { access_token, scope } = await refreshAccessToken(
          {
            clientId: clientIdOf(connection),
            clientSecret: secret.client_secret,
            refreshToken: secret.refresh_token,
          },
          fetcher,
        );
        redactor.addSecret(access_token);
        unchanged();
        if (verifyScopes && scope !== undefined) {
          const effective = new Set(scope.split(/\s+/).filter(Boolean));
          if (
            effective.size !== connection.scopes.length ||
            !connection.scopes.every((granted) => effective.has(granted))
          ) {
            throw new AppError(
              403,
              'google.scope_changed',
              'Google-Berechtigungen haben sich geändert. Bitte neu verbinden. / Google permissions changed. Reconnect Google.',
            );
          }
        }
        return access_token;
      } catch (error) {
        if ((error as AppError).code === 'google.invalid_grant') {
          unchanged();
          repos.connections.update(id, { status: 'error' });
        }
        throw error;
      }
    },

    registerSecrets() {
      let failed = 0;
      for (const { id } of repos.secrets.list()) {
        try {
          vault.reveal(id);
        } catch {
          failed++;
        }
      }
      for (const { secret_ref } of repos.connections.listByType('google')) {
        try {
          if (secret_ref) googleSecret(vault.reveal(secret_ref));
        } catch {
          // counted above
        }
      }
      for (const { secret_ref } of repos.connections.listByType(GRAPH_CONNECTION_TYPE)) {
        try {
          if (!secret_ref) continue;
          const value = JSON.parse(vault.reveal(secret_ref)) as Record<string, unknown>;
          for (const field of ['client_secret', 'refresh_token']) {
            if (typeof value[field] === 'string') redactor.addSecret(value[field]);
          }
        } catch {
          // Decryption failures are counted above.
        }
      }
      return { failed };
    },
  };
}
