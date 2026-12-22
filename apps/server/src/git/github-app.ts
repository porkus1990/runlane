import { createPrivateKey, sign } from 'node:crypto';
import type { RepoRef } from '@werkbank/providers';
import type { Actor } from '@werkbank/shared';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';

export const GITHUB_APP = 'github_app';
const API = 'https://api.github.com';
const id = z.number().int().positive();
const segment = z
  .string()
  .regex(/^(?!\.{1,2}$)[a-zA-Z0-9_.-]+$/)
  .max(100);
const permissions = z.record(z.string(), z.enum(['read', 'write', 'admin']));
const repoSchema = z
  .object({
    id,
    name: segment,
    owner: z.object({ login: segment }),
    private: z.boolean(),
    archived: z.boolean(),
    default_branch: z.string().min(1).max(255),
  })
  .transform(({ owner, ...repo }) => ({ ...repo, owner: owner.login }));
const catalogSchema = z.object({ repositories: z.array(repoSchema).max(100) });
const installationSchema = z.object({
  id,
  app_id: id,
  app_slug: segment,
  account: z.object({ login: segment }),
  permissions,
  suspended_at: z.string().nullable(),
});
const installationConfig = z.object({
  app_id: id,
  installation_id: id,
  app_slug: segment,
  account: segment,
  permissions,
  repositories: z.array(
    z.object({
      id,
      name: segment,
      owner: segment,
      private: z.boolean(),
      archived: z.boolean(),
      default_branch: z.string().min(1).max(255),
    }),
  ),
  allowed: z.array(id),
});
const appTokenSchema = z.object({ token: z.string().min(1).max(4096) });

export type InstallationConfig = z.infer<typeof installationConfig>;
type Selection = {
  config: InstallationConfig;
  repository: InstallationConfig['repositories'][number];
};
type Capability =
  'metadata' | 'read' | 'fetch' | 'inspect' | 'push' | 'pull' | 'review' | 'merge' | 'issues';

const rights = {
  metadata: {},
  read: {
    contents: 'read',
    pull_requests: 'read',
    checks: 'read',
    statuses: 'read',
    issues: 'read',
  },
  fetch: { contents: 'read' },
  inspect: { pull_requests: 'read' },
  push: { contents: 'write' },
  pull: { contents: 'read', pull_requests: 'write' },
  review: { contents: 'read', pull_requests: 'write', checks: 'read', statuses: 'read' },
  merge: { contents: 'write', pull_requests: 'read', checks: 'read', statuses: 'read' },
  issues: { issues: 'write' },
} as const;

export function githubAppRevoked() {
  return new AppError(
    403,
    'github-app.revoked',
    'Für dieses Repository fehlt die GitHub-App-Freigabe.',
  );
}

const unavailable = () =>
  new AppError(502, 'github-app.unavailable', 'GitHub konnte nicht erreicht werden.');
const invalid = () =>
  new AppError(
    400,
    'github-app.installation',
    'GitHub-App-ID, Installation und privaten Schlüssel prüfen.',
  );

function jwt(appId: number, pem: string): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 480, iss: String(appId) })}`;
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'rsa') throw invalid();
    return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`;
  } catch {
    throw invalid();
  }
}

async function request(
  ctx: AppContext,
  token: string,
  path: string,
  body?: object,
): Promise<Response> {
  let response: Response;
  try {
    response = await ctx.fetcher(`${API}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'runlane',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw unavailable();
  }
  if (!response.ok) await response.body?.cancel().catch(() => {});
  return response;
}

async function read<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw unavailable();
  return parsed.data;
}

async function catalog(ctx: AppContext, appId: number, installationId: number, pem: string) {
  const appJwt = jwt(appId, pem);
  const installation = await request(ctx, appJwt, `/app/installations/${installationId}`);
  if ([401, 403, 404].includes(installation.status)) throw invalid();
  if (!installation.ok) throw unavailable();
  const info = await read(installation, installationSchema);
  if (info.id !== installationId || info.app_id !== appId || info.suspended_at) throw invalid();
  // The catalog credential only reads repository metadata and only stays in this request.
  const grant = await request(ctx, appJwt, `/app/installations/${installationId}/access_tokens`, {
    permissions: { metadata: 'read' },
  });
  if (!grant.ok) throw unavailable();
  const { token } = await read(grant, appTokenSchema);
  ctx.redactor.addSecret(token);
  const repositories: InstallationConfig['repositories'] = [];
  for (let page = 1; page <= 20; page++) {
    const response = await request(
      ctx,
      token,
      `/installation/repositories?per_page=100&page=${page}`,
    );
    if (!response.ok) throw unavailable();
    repositories.push(...(await read(response, catalogSchema)).repositories);
    if (!/rel="next"/.test(response.headers.get('link') ?? '')) {
      return {
        app_id: appId,
        installation_id: installationId,
        account: info.account.login,
        app_slug: info.app_slug,
        permissions: info.permissions,
        repositories,
      };
    }
  }
  throw new AppError(
    409,
    'github-app.too_many',
    'Bitte die GitHub-Installation auf ausgewählte Repositories begrenzen.',
  );
}

function get(ctx: AppContext, connectionId: string): InstallationConfig {
  const row = ctx.repos.connections.get(connectionId);
  if (row?.type !== GITHUB_APP) throw notFound();
  return installationConfig.parse(row.config);
}

export const isGithubApp = (ctx: AppContext, connectionId: string | null) =>
  !!connectionId && ctx.repos.connections.get(connectionId)?.type === GITHUB_APP;

function sameRepo(a: RepoRef, b: RepoRef): boolean {
  return (
    a.name.toLowerCase() === b.name.toLowerCase() && a.owner.toLowerCase() === b.owner.toLowerCase()
  );
}

export function appSelection(ctx: AppContext, connectionId: string, repo: RepoRef): Selection {
  const config = get(ctx, connectionId);
  const repository = config.repositories.find((candidate) => sameRepo(candidate, repo));
  if (!repository || repository.archived || !config.allowed.includes(repository.id))
    throw githubAppRevoked();
  return { config, repository };
}

export function githubAppProviderFetch(
  ctx: AppContext,
  connectionId: string,
  repo: RepoRef,
): typeof fetch {
  const granted = appSelection(ctx, connectionId, repo);
  const check = () => {
    const current = appSelection(ctx, connectionId, repo);
    if (current.repository.id !== granted.repository.id) throw githubAppRevoked();
  };
  return async (input, init) => {
    check();
    const response = await ctx.fetcher(input, { ...init, redirect: 'error' });
    check();
    return response;
  };
}

export async function connectGithubApp(
  ctx: AppContext,
  input: { app_id: number; installation_id: number; private_key: string },
  actor: Actor,
) {
  ctx.redactor.addSecret(input.private_key);
  const remote = await catalog(ctx, input.app_id, input.installation_id, input.private_key);
  if (
    ctx.repos.connections
      .listByType(GITHUB_APP)
      .some((row) => row.config['installation_id'] === remote.installation_id)
  )
    throw new AppError(409, 'github-app.exists', 'Diese Installation ist bereits verbunden.');
  const row = ctx.connections.create(
    {
      type: GITHUB_APP,
      name: `${remote.app_slug} · ${remote.account}`,
      config: { ...remote, allowed: [] },
      secret: input.private_key,
    },
    actor,
  );
  return { id: row.id, ...get(ctx, row.id) };
}

export function listGithubApps(ctx: AppContext) {
  return ctx.repos.connections
    .listByType(GITHUB_APP)
    .map((row) => ({ id: row.id, ...get(ctx, row.id) }));
}

export async function refreshGithubApp(ctx: AppContext, connectionId: string, actor: Actor) {
  const { app_id, installation_id } = get(ctx, connectionId);
  const key = ctx.connections.getSecret(connectionId, { actor, purpose: 'github-app.refresh' });
  const remote = await catalog(ctx, app_id, installation_id, key);
  const known = new Set(
    remote.repositories.filter((repo) => !repo.archived).map((repo) => repo.id),
  );
  const allowed = get(ctx, connectionId).allowed.filter((repoId) => known.has(repoId));
  ctx.connections.update(connectionId, { config: { ...remote, allowed } }, actor);
  return { id: connectionId, ...get(ctx, connectionId) };
}

export function selectGithubRepo(
  ctx: AppContext,
  connectionId: string,
  repoId: number,
  allowed: boolean,
  actor: Actor,
) {
  const config = get(ctx, connectionId);
  const repository = config.repositories.find((repo) => repo.id === repoId);
  if (!repository || (allowed && repository.archived)) throw githubAppRevoked();
  const selection = new Set(config.allowed);
  if (selection.has(repoId) === allowed) return { id: connectionId, ...config };
  if (allowed) selection.add(repoId);
  else selection.delete(repoId);
  ctx.db.transaction(() => {
    ctx.connections.update(connectionId, { config: { ...config, allowed: [...selection] } }, actor);
    ctx.repos.auditLog.create({
      actor,
      action: allowed ? 'github-app.repository_allowed' : 'github-app.repository_revoked',
      target: connectionId,
      details: { repository_id: repoId, repository: `${repository.owner}/${repository.name}` },
    });
  });
  return { id: connectionId, ...get(ctx, connectionId) };
}

export async function githubAppToken(
  ctx: AppContext,
  connectionId: string,
  repo: RepoRef,
  access: { actor: Actor; purpose: string },
  capability: Capability,
): Promise<string> {
  const { config, repository } = appSelection(ctx, connectionId, repo);
  const key = ctx.connections.getSecret(connectionId, access);
  // Optional read permissions are omitted if the app has not requested them. GitHub still applies
  // the required permission for every API operation; displaying missing rights stays possible.
  const scopedRights = Object.fromEntries(
    Object.entries(rights[capability]).filter(
      ([name, requested]) =>
        requested === 'write' ||
        config.permissions[name] === 'read' ||
        config.permissions[name] === 'write',
    ),
  );
  if (capability === 'fetch' && !scopedRights['contents'])
    throw new AppError(
      403,
      'github-app.permissions',
      'Die GitHub-App braucht Leserechte für Inhalte.',
    );
  if (
    Object.entries(scopedRights).some(
      ([name, permission]) => permission === 'write' && config.permissions[name] !== 'write',
    )
  )
    throw new AppError(
      403,
      'github-app.permissions',
      'Die GitHub-App braucht Schreibrechte für diesen Vorgang.',
    );
  const response = await request(
    ctx,
    jwt(config.app_id, key),
    `/app/installations/${config.installation_id}/access_tokens`,
    {
      repository_ids: [repository.id],
      permissions: { metadata: 'read', ...scopedRights },
    },
  );
  if ([401, 403, 404, 422].includes(response.status)) throw githubAppRevoked();
  if (!response.ok) throw unavailable();
  const { token } = await read(response, appTokenSchema);
  ctx.redactor.addSecret(token);
  // A grant can finish after the owner removes the repository. Discard that credential.
  if (appSelection(ctx, connectionId, repo).repository.id !== repository.id)
    throw githubAppRevoked();
  return token;
}
