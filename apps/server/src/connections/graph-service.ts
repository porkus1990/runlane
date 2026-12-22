import { newId } from '@werkbank/db';
import {
  GRAPH_CONNECTION_TYPE,
  GRAPH_SCOPES,
  graphTargetSchema,
  idSchema,
  type Actor,
  type Connection,
  type GraphCapability,
} from '@werkbank/shared';
import { z } from 'zod';
import { AppError, notFound } from '../errors.ts';
import {
  exchangeGraph,
  graphDenied,
  refreshGraph,
  startGraph,
  type GraphAuthorization,
} from './graph.ts';
import type { ConnectionServiceOptions, SecretAccess } from './service.ts';

export const graphCreateSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  target: graphTargetSchema,
  client_secret: z.string().trim().min(8).max(4096),
});
const graphSecretSchema = z.strictObject({
  client_secret: z.string().min(8),
  refresh_token: z.string().min(1).optional(),
});
type GraphSecret = z.output<typeof graphSecretSchema>;
type GraphCreate = z.output<typeof graphCreateSchema>;

const changed = () =>
  new AppError(409, 'graph.changed', 'Microsoft-Verbindung wurde geändert. Bitte erneut laden.');
const publicGraph = ({ secret_ref: _secretRef, ...row }: Connection) => ({
  ...row,
  secret_hint: null,
});
const now = () => new Date().toISOString();

export function graphService({
  db,
  repos,
  vault,
  redactor,
  fetcher,
  graphEnabled,
}: ConnectionServiceOptions) {
  const authorize = (actor: Actor) => {
    const owner = actor.startsWith('user:') ? actor.slice(5) : '';
    if (repos.users.get(owner)?.role !== 'owner' || repos.access.identity(owner)?.disabled)
      throw notFound();
    return owner;
  };

  function find(id: string, actor: Actor) {
    const owner = authorize(actor);
    const row = repos.connections.get(id);
    if (row?.type !== GRAPH_CONNECTION_TYPE || row.config['owner_id'] !== owner) throw notFound();
    const { owner_id: _owner, grant_revision, ...raw } = row.config;
    const target = graphTargetSchema.safeParse(raw);
    if (!row.secret_ref || !target.success || !idSchema.safeParse(grant_revision).success)
      throw changed();
    return {
      row,
      target: target.data,
      revision: grant_revision as string,
      secretRef: row.secret_ref,
    };
  }

  function enabled() {
    if (!graphEnabled)
      throw new AppError(403, 'graph.disabled', 'Microsoft Graph ist deaktiviert.');
  }

  function secret(ref: string) {
    let value: GraphSecret;
    try {
      value = graphSecretSchema.parse(JSON.parse(vault.reveal(ref)));
    } catch {
      throw changed();
    }
    redactor.addSecret(value.client_secret);
    if (value.refresh_token) redactor.addSecret(value.refresh_token);
    return value;
  }

  const audit = (actor: Actor, action: string, target: string, details?: Record<string, unknown>) =>
    repos.auditLog.create({ actor, action, target, ...(details ? { details } : {}) });

  function persist(
    row: Connection,
    ref: string,
    value: GraphSecret,
    scopes: string[],
    status: Connection['status'],
    invalidate: boolean,
  ) {
    vault.replace(ref, JSON.stringify(value));
    return repos.connections.update(row.id, {
      config: invalidate ? { ...row.config, grant_revision: newId() } : row.config,
      scopes,
      status,
      last_checked_at: now(),
    })!;
  }

  // Serialise renewals in one process and still compare the encrypted revision in the
  // transaction to reject a concurrent consent or revocation from another process.
  const refreshing = new Map<string, Promise<string>>();
  function checkFresh(
    id: string,
    actor: Actor,
    before: ReturnType<typeof find>,
    iv: string | undefined,
  ) {
    const current = find(id, actor);
    if (
      current.revision !== before.revision ||
      current.secretRef !== before.secretRef ||
      repos.secrets.get(before.secretRef)?.iv !== iv
    )
      throw changed();
    return current.row;
  }

  return {
    listGraph(actor: Actor) {
      const owner = authorize(actor);
      return repos.connections
        .listByType(GRAPH_CONNECTION_TYPE)
        .filter((row) => row.config['owner_id'] === owner)
        .map(publicGraph);
    },

    createGraph(raw: GraphCreate, actor: Actor) {
      enabled();
      const owner = authorize(actor);
      const input = graphCreateSchema.parse(raw);
      redactor.addSecret(input.client_secret);
      return db.transaction(() => {
        const secret_ref = vault.store(JSON.stringify({ client_secret: input.client_secret }));
        const row = repos.connections.create({
          type: GRAPH_CONNECTION_TYPE,
          name: input.name,
          config: { ...input.target, owner_id: owner, grant_revision: newId() },
          secret_ref,
        });
        audit(actor, 'graph.created', row.id, { service: input.target.service });
        return publicGraph(row);
      });
    },

    startGraph(id: string, capability: GraphCapability, redirectUri: string, actor: Actor) {
      enabled();
      const current = find(id, actor);
      const allowed = GRAPH_SCOPES[current.target.service];
      const requested = allowed[capability];
      if (!requested) throw graphDenied();
      const scope = [
        ...new Set([
          ...current.row.scopes.filter((s) => Object.values(allowed).includes(s)),
          requested,
        ]),
      ];
      return startGraph(current.target, scope, current.revision, redirectUri);
    },

    async connectGraph(
      id: string,
      grant: GraphAuthorization,
      code: string,
      actor: Actor,
      assertSession: () => void,
    ) {
      enabled();
      const initial = find(id, actor);
      if (grant.revision !== initial.revision) throw changed();
      const { client_secret } = secret(initial.secretRef);
      audit(actor, 'secret.used', id, { purpose: 'graph.consent' });
      const result = await exchangeGraph(initial.target, client_secret, grant, code, fetcher);
      redactor.addSecret(result.accessToken);
      if (result.refreshToken) redactor.addSecret(result.refreshToken);
      if (!result.refreshToken)
        throw new AppError(422, 'graph.offline', 'Microsoft hat keinen Offlinezugriff erteilt.');
      // The service stays usable with its old rights if incremental consent was declined.
      if (!grant.scopes.every((s) => result.scopes.includes(s))) throw graphDenied();
      assertSession();
      return db.transaction(() => {
        const current = find(id, actor);
        if (current.revision !== grant.revision) throw changed();
        const scopes = grant.scopes;
        const row = persist(
          current.row,
          current.secretRef,
          {
            client_secret,
            refresh_token: result.refreshToken,
          },
          scopes,
          'ok',
          true,
        );
        audit(actor, 'graph.authorized', id, { scopes });
        return publicGraph(row);
      });
    },

    revokeGraph(id: string, actor: Actor) {
      // Local revocation is still available when new Graph use has been disabled.
      return db.transaction(() => {
        const { row, secretRef } = find(id, actor);
        const { client_secret } = secret(secretRef);
        const next = persist(row, secretRef, { client_secret }, [], 'unchecked', true);
        audit(actor, 'graph.revoked', id);
        return publicGraph(next);
      });
    },

    async graphAccessToken(id: string, access: SecretAccess, requiredScopes: readonly string[]) {
      enabled();
      // Verify before waiting on another actor's operation.
      const current = find(id, access.actor);
      const allowed = Object.values(GRAPH_SCOPES[current.target.service]);
      if (!requiredScopes.length || !requiredScopes.every((scope) => allowed.includes(scope)))
        throw graphDenied();

      const scopes = [...new Set(requiredScopes)];
      const renew = async (): Promise<string> => {
        const initial = find(id, access.actor);
        if (initial.row.status !== 'ok' || !scopes.every((s) => initial.row.scopes.includes(s)))
          throw graphDenied();
        const iv = repos.secrets.get(initial.secretRef)?.iv;
        const credential = secret(initial.secretRef);
        if (!credential.refresh_token) throw graphDenied();
        audit(access.actor, 'secret.used', id, { purpose: access.purpose });
        try {
          const result = await refreshGraph(
            initial.target,
            credential.client_secret,
            credential.refresh_token,
            scopes,
            fetcher,
          );
          redactor.addSecret(result.accessToken);
          if (result.refreshToken) redactor.addSecret(result.refreshToken);
          const retained = initial.row.scopes.filter(
            (s) => !scopes.includes(s) || result.scopes.includes(s),
          );
          const lost = retained.length !== initial.row.scopes.length;
          db.transaction(() => {
            const row = checkFresh(id, access.actor, initial, iv);
            if (lost || result.refreshToken)
              persist(
                row,
                initial.secretRef,
                {
                  client_secret: credential.client_secret,
                  refresh_token: result.refreshToken ?? credential.refresh_token,
                },
                retained,
                retained.length ? 'ok' : 'error',
                lost,
              );
          });
          if (lost) throw graphDenied();
          return result.accessToken;
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === 'graph.expired' || error.code === 'graph.identity')
          ) {
            db.transaction(() => {
              const row = checkFresh(id, access.actor, initial, iv);
              persist(
                row,
                initial.secretRef,
                { client_secret: credential.client_secret },
                [],
                'error',
                true,
              );
              audit(access.actor, 'graph.invalidated', id, { code: error.code });
            });
          }
          throw error;
        }
      };
      const previous = refreshing.get(id);
      const operation = previous ? previous.catch(() => undefined).then(renew) : renew();
      refreshing.set(id, operation);
      try {
        return await operation;
      } finally {
        if (refreshing.get(id) === operation) refreshing.delete(id);
      }
    },
  };
}
