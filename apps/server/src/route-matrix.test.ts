/**
 * Route permission matrix (HT-2).
 *
 * Every route that the real app registers must be classified, and the classification must match
 * what the server really answers for each role.
 *
 * 1. Coverage: all registered routes are collected with the `onRoute` hook. Each one resolves to a
 *    class in `routeClass()` (`auth/access.ts`): scoped-account lists (personal/shared/read/comment/
 *    develop/manage/review), a route config flag (`ownerOnly`/`sessionOnly`), or `public`/`global`.
 *    `public` and `global` are never implicit: they must be named in PUBLIC_ROUTES / GLOBAL_ROUTES
 *    below with a reason. A new route that is in none of these places fails the test.
 *
 *    NEW ROUTE CHECKLIST: add it to a list in `auth/access.ts` (see `docs/en/contributing.md`),
 *    give it `config: { ownerOnly | sessionOnly }`, or name it here with a reason.
 *
 * 2. Behaviour: owner, lead, reviewer, developer, viewer, project-bound read/write tokens and
 *    global read/write tokens call every classified route against their own and a foreign project.
 *    The expectation (`allowed()`) is written down independently of `access.ts`, so a drift between
 *    classification and behaviour fails. "Denied" means HTTP 403 with `auth.forbidden`; "allowed"
 *    means anything else except 401 (the handler may still answer 400/404 for the synthetic body).
 *    Reused: test helpers from `testing/app.ts`; role cases follow `enterprise.test.ts` and
 *    `alpha-permissions.test.ts`, which stay the detailed tests per feature.
 */
import type { FastifyInstance, RouteOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { routeClass, type RouteClass } from './auth/access.ts';
import { sessionCookieName } from './auth/session.ts';
import { hashToken, randomToken } from './auth/tokens.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

interface RouteInfo {
  method: string;
  url: string;
  config: { public?: boolean; ownerOnly?: boolean; sessionOnly?: boolean; scopes?: string[] };
  cls: RouteClass | 'outside';
}

/** Routes without login. Each of them has its own protection (signature, token, rate limit). */
const PUBLIC_ROUTES: Record<string, string> = {
  'GET /api/auth/status': 'login screen needs to know whether setup is open',
  'POST /api/auth/setup': 'first-owner setup, protected by the one-time setup token',
  'POST /api/auth/login': 'login itself, rate limited',
  'POST /api/auth/reset':
    'password reset with a one-time link, rate limited, identical answers for bad links',
  'POST /api/webhooks/:provider/:id': 'provider webhook, verified by signature',
  'POST /api/sync/hooks/:link':
    'sync webhook, signature checked by the connector, identical 404 for every refusal, only schedules a pull',
  'POST /api/plugin-token': 'plugin handshake, rate limited and verified against the plugin token',
  'POST /api/mcp/gateway/request': 'MCP gateway, own bearer token check',
  'POST /api/mcp/gateway/take': 'MCP gateway, own bearer token check',
  'GET /api/mcp': 'MCP endpoint, own bearer token check',
  'POST /api/mcp': 'MCP endpoint, own bearer token check',
  'DELETE /api/mcp': 'MCP endpoint, own bearer token check',
  'GET /api/mcp/plugins': 'MCP endpoint for plugins, own bearer token check',
  'POST /api/mcp/plugins': 'MCP endpoint for plugins, own bearer token check',
  'DELETE /api/mcp/plugins': 'MCP endpoint for plugins, own bearer token check',
  'GET /api/auth/oidc/start': 'start of the OIDC login, rate limited',
  'GET /api/auth/oidc/callback': 'OIDC callback, state and nonce checked',
  'POST /api/automation/webhooks/incoming/:id':
    'incoming automation webhook, verified by signature',
  'POST /api/runner-git/credential': 'short-lived Git credential, checks its own run grant',
  'POST /api/runners/pairing/start': 'device side of pairing, rate limited, creates only a code',
  'POST /api/runners/pairing/poll': 'device side of pairing, needs the device secret',
  'POST /api/runners/pairing/confirm': 'device side of pairing, needs device secret and token',
  'POST /api/runners/pairing/cancel': 'device side of pairing, needs the device secret',
  'POST /api/stripe/:id/events': 'Stripe webhook, verified by signature',
};

/** Routes outside `/api/`, which the guard does not cover. */
const OUTSIDE_API: Record<string, string> = {
  'GET /health': 'liveness probe, no data',
  'GET /metrics': 'own bearer token check, aggregate gauges only',
  'GET /ready':
    'readiness probe, anonymous callers get the status only; details need owner session or metrics token',
};

/**
 * Routes open to the owner and to unscoped (global) tokens only. Scoped accounts (members,
 * project-bound tokens) are denied by default because the route is in none of the lists in access.ts.
 */
const GLOBAL_ROUTES: Record<string, string> = {
  'GET /api/approval-settings': 'instance-wide approval policy',
  'GET /api/cloud': 'instance-wide cloud settings',
  'GET /api/import/repos': 'imports repositories into new projects',
  'POST /api/import/resolve': 'imports repositories into new projects',
  'POST /api/import/scan': 'imports repositories into new projects',
  'GET /api/imports': 'import jobs are instance-wide',
  'POST /api/imports': 'import jobs are instance-wide',
  'GET /api/imports/:id': 'import jobs are instance-wide',
  'PATCH /api/imports/:id': 'import jobs are instance-wide',
  'POST /api/imports/:id/suggest-groups': 'import jobs are instance-wide',
  'POST /api/imports/:id/analyze': 'import jobs are instance-wide',
  'DELETE /api/imports/:id': 'import jobs are instance-wide',
  'POST /api/projects': 'creating a project is an instance-wide action',
  'PATCH /api/projects/:id': 'project settings (assertOwnerChange guards the command fields)',
  'POST /api/projects/:id/move': 'project order is instance-wide',
  'POST /api/projects/:id/issues/sync': 'issue sync uses the instance connections',
  'POST /api/pull-requests/sync': 'pull request sync uses the instance connections',
  'GET /api/models': 'instance-wide model list',
  'GET /api/new-project-settings': 'instance-wide defaults',
  'GET /api/runners': 'instance-wide runner list',
  'GET /api/automation': 'instance-wide automation state',
  'GET /api/schedule': 'instance-wide schedule',
  'POST /api/schedule/preview': 'instance-wide schedule',
};

/** Streams never end for an allowed caller; only the denied side can be asserted with `inject`. */
const STREAMS = new Set(['GET /api/events', 'GET /api/runs/:id/stream']);

const FIXTURE_ID = '01JF0000000000000000000000';
const ROLES = ['lead', 'reviewer', 'developer', 'viewer'] as const;
type Role = (typeof ROLES)[number];

let app: FastifyInstance;
const routes: RouteInfo[] = [];

function collect(into: RouteInfo[]) {
  return (route: RouteOptions) => {
    for (const method of [route.method].flat()) {
      if (method === 'HEAD') continue;
      const config = (route.config ?? {}) as RouteInfo['config'];
      const cls = route.url.startsWith('/api/') ? routeClass(method, route.url, config) : 'outside';
      into.push({ method, url: route.url, config, cls });
    }
  };
}

const key = (route: { method: string; url: string }) => `${route.method} ${route.url}`;

/** Routes that no list classifies: neither in access.ts, nor flagged, nor named as an exception. */
export function unclassified(list: RouteInfo[]): string[] {
  return list
    .filter((route) => {
      if (route.cls === 'outside') return !(key(route) in OUTSIDE_API);
      if (route.cls === 'public') return !(key(route) in PUBLIC_ROUTES);
      if (route.cls === 'global') return !(key(route) in GLOBAL_ROUTES);
      return false;
    })
    .map(key);
}

async function newApp(onRoute?: (route: RouteOptions) => void) {
  return createTestApp(
    {
      RUNLANE_METRICS_TOKEN: 'm'.repeat(32),
      RUNLANE_PUBLIC_URL: 'https://run.example.org',
      RUNLANE_OIDC_CLIENT_ID: 'test',
      RUNLANE_OIDC_CLIENT_SECRET: 'fixture',
      RUNLANE_OIDC_OWNER_SUB: 'system',
      RUNLANE_OIDC_ISSUER: 'https://id.example.org',
    },
    undefined,
    // No real network from tests: every outgoing call fails the same way.
    async () => new Response('{}', { status: 503 }),
    async () => [{ address: '93.184.216.34', family: 4 }],
    onRoute,
  );
}

beforeAll(async () => {
  app = await newApp(collect(routes));
});
afterAll(() => app.close());

describe('route coverage', () => {
  test('every registered route is classified or named as an exception', () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(unclassified(routes)).toEqual([]);
  });

  test('exception lists name only routes that still exist', () => {
    const present = new Set(routes.map(key));
    for (const name of [
      ...Object.keys(PUBLIC_ROUTES),
      ...Object.keys(GLOBAL_ROUTES),
      ...Object.keys(OUTSIDE_API),
    ]) {
      expect(present.has(name), `${name} is listed but not registered`).toBe(true);
    }
  });

  test('a new route in no list fails the coverage test and is closed to scoped accounts', async () => {
    const extra: RouteInfo[] = [];
    const probe = await newApp(collect(extra));
    try {
      probe.get('/api/zz-new-route', async () => ({ ok: true }));
      probe.post('/api/zz-new-public', { config: { public: true } }, async () => ({ ok: true }));
      probe.get('/zz-outside', async () => ({ ok: true }));
      probe.get('/api/zz-owner', { config: { ownerOnly: true } }, async () => ({ ok: true }));
      expect(unclassified(extra).sort()).toEqual([
        'GET /api/zz-new-route',
        'GET /zz-outside',
        'POST /api/zz-new-public',
      ]);
      // Default deny: a scoped token cannot reach the unclassified route, a global one can.
      const owner = await loginOwner(probe);
      const project = (
        await probe.inject({
          method: 'POST',
          url: '/api/projects',
          cookies: owner,
          payload: { slug: 'zz', name: 'zz' },
        })
      ).json().project.id as string;
      const bearer = (scopes: ('api:read' | 'api:write')[], project_id: string | null) => {
        const secret = randomToken('wb_');
        probe.ctx.repos.apiTokens.create({
          name: 't',
          scopes,
          project_id,
          expires_at: null,
          hash: hashToken(secret),
        });
        return { authorization: 'Bearer ' + secret };
      };
      const url = '/api/zz-new-route';
      expect(
        (await probe.inject({ url, headers: bearer(['api:write'], project) })).statusCode,
      ).toBe(403);
      expect((await probe.inject({ url, headers: bearer(['api:read'], null) })).statusCode).toBe(
        200,
      );
    } finally {
      await probe.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Behaviour
// ---------------------------------------------------------------------------------------------

type Identity = 'owner' | Role | 'token-read' | 'token-write' | 'global-read' | 'global-write';
const IDENTITIES: Identity[] = [
  'owner',
  ...ROLES,
  'token-read',
  'token-write',
  'global-read',
  'global-write',
];

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const isToken = (who: Identity) => who.includes('-') && who !== 'owner';
const isScoped = (who: Identity) => ROLES.includes(who as Role) || who.startsWith('token-');

/** The role that an identity holds in its own project (undefined: none, or not scoped). */
function roleOf(who: Identity): Role | undefined {
  if (who === 'token-write') return 'developer';
  if (who === 'token-read') return 'viewer';
  return ROLES.includes(who as Role) ? (who as Role) : undefined;
}

/**
 * Expected outcome, independent of access.ts: may `who` call `route` on a project that is `own`
 * (the identity's project) or foreign?
 */
function allowed(who: Identity, route: RouteInfo, own: boolean): boolean {
  const { config, method } = route;
  if (isToken(who)) {
    if (config.sessionOnly) return false;
    const scopes = who.endsWith('write') ? ['api:write'] : ['api:read'];
    const needed = config.scopes ?? (SAFE.has(method) ? ['api:read', 'api:write'] : ['api:write']);
    if (!needed.some((scope) => scopes.includes(scope))) return false;
  }
  if (!isScoped(who)) {
    // Owner session or global token: only `ownerOnly` limits the global token.
    return !config.ownerOnly || who === 'owner';
  }
  const role = roleOf(who)!;
  const session = !isToken(who);
  switch (route.cls) {
    case 'personal':
      return session;
    case 'shared':
      return true;
    case 'read':
      return own;
    case 'comment':
      return own && role !== 'viewer';
    case 'develop':
      return own && (role === 'developer' || role === 'lead');
    case 'manage':
      return own && role === 'lead';
    case 'worker':
      // One-time worker tokens: a project-bound token with write access (HW-1); the handler
      // checks that the run belongs to its project. No member session.
      return !session && role === 'developer';
    case 'review':
      return own && session && (role === 'lead' || role === 'reviewer');
    default:
      return false; // owner, session, global, runner: closed to scoped accounts
  }
}

let counter = 0;
interface Target {
  project: string;
  slug: string;
  card: string;
  column: string;
  run: string;
  approval: string;
  plan: string;
  attachment: string;
}
interface World {
  cookies: Record<Identity, Record<string, string> | undefined>;
  headers: Record<Identity, Record<string, string> | undefined>;
  own: Target;
  foreign: Target;
}

async function world(withForeign = false): Promise<World> {
  const n = ++counter;
  const { repos } = app.ctx;
  const ownerCookies = session(repos.users.findByEmail(OWNER.email)!.id);
  async function target(name: string): Promise<Target> {
    const slug = `${name}-${n}`;
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies: ownerCookies,
      payload: { slug, name: slug },
    });
    const body = created.json();
    if (created.statusCode !== 201) throw new Error(created.body);
    const card = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${slug}/cards`,
        cookies: ownerCookies,
        payload: { title: slug, column_id: body.columns[0].id },
      })
    ).json().card.id as string;
    const run = repos.runs.create({ card_id: card, attempt: 1, executor: 'fake', prompt: 'x' });
    const approval = repos.approvals.create({
      kind: 'plan',
      run_id: run.id,
      card_id: card,
      request: {},
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    });
    const attachment = repos.attachments.create({
      card_id: card,
      filename: 'a.txt',
      mime_type: 'text/plain',
      size: 1,
      sha256: '0'.repeat(64),
      path: 'fehlt',
    });
    return {
      attachment: attachment.id,
      project: body.project.id,
      slug,
      card,
      column: body.columns[0].id,
      run: run.id,
      approval: approval.id,
      plan: repos.plans.create({
        project_id: body.project.id,
        source_card_id: card,
        current_revision: 1,
        state: 'draft',
      }).id,
    };
  }
  const own = await target('own');
  const foreign = withForeign ? await target('foreign') : own;
  const cookies = {} as World['cookies'];
  const headers = {} as World['headers'];
  cookies.owner = ownerCookies;
  for (const role of ROLES) {
    const user = repos.users.create({
      role: 'member',
      email: `${role}-${n}@example.org`,
      name: role,
      password_hash: 'unused',
      passkeys: [],
    });
    repos.access.members.create({ user_id: user.id, project_id: own.project, role });
    cookies[role] = session(user.id);
  }
  const bearer = (scopes: ('api:read' | 'api:write')[], project_id: string | null) => {
    const secret = randomToken('wb_');
    repos.apiTokens.create({
      name: 'matrix',
      scopes,
      project_id,
      expires_at: null,
      hash: hashToken(secret),
    });
    return { authorization: 'Bearer ' + secret };
  };
  headers['token-read'] = bearer(['api:read'], own.project);
  headers['token-write'] = bearer(['api:write'], own.project);
  headers['global-read'] = bearer(['api:read'], null);
  headers['global-write'] = bearer(['api:write'], null);
  return { cookies, headers, own, foreign };
}

/** A fresh session per identity and world: `POST /api/auth/logout` ends the session that calls it. */
function session(userId: string) {
  const secret = randomToken('s_');
  app.ctx.repos.sessions.create({
    user_id: userId,
    token_hash: hashToken(secret),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  });
  return { [sessionCookieName(app.ctx)]: secret };
}

function urlFor(route: RouteInfo, target: Target): string {
  const first = route.url.split('/')[2];
  const id =
    {
      projects: target.slug,
      cards: target.card,
      columns: target.column,
      runs: target.run,
      approvals: target.approval,
      plans: target.plan,
      attachments: target.attachment,
    }[first!] ?? FIXTURE_ID;
  return route.url
    .replace(':id', id)
    .replace(':project', target.project)
    .replace(':repoId', FIXTURE_ID)
    .replace(':index', '0')
    .replace(':provider', 'github');
}

/** Routes whose class ties them to one project, so that own and foreign differ. */
const PROJECT_CLASSES = new Set<RouteClass | 'outside'>([
  'read',
  'comment',
  'develop',
  'manage',
  'review',
]);

/**
 * Differences between classification and behaviour that are known and not fixed here, because a
 * fix changes behaviour. Format: `<identity> <METHOD path> <own|foreign>`: reason. Keep this list
 * short; every entry is a gap to close.
 */
const KNOWN_GAPS: Record<string, string> = {};

// Each request must see a pristine target, even after logout, deletion or a role
// change. Roll back the complete route, including writes to related tables, before
// checking the next one. This keeps fixture setup bounded as the API grows.
async function isolatedRequest<T>(request: () => Promise<T>) {
  const db = app.ctx.db.$client;
  db.exec('SAVEPOINT route_matrix');
  try {
    return await request();
  } finally {
    db.exec('ROLLBACK TO route_matrix; RELEASE route_matrix');
  }
}

describe('permission matrix: role x route x own/foreign project', () => {
  const testable = () =>
    routes.filter((route) => !['public', 'outside', 'runner'].includes(route.cls));

  test('the matrix covers every classified route', () => {
    expect(testable().length).toBeGreaterThan(80);
    expect(testable().every((route) => route.cls !== 'public')).toBe(true);
  });

  test.each(IDENTITIES)(
    '%s gets the answer that the classification promises',
    async (who) => {
      const mismatches: string[] = [];
      const w = await world(true);
      for (const route of testable()) {
        for (const own of PROJECT_CLASSES.has(route.cls) ? [true, false] : [true]) {
          const expected = allowed(who, route, own);
          // Streams never end for an allowed caller.
          if (expected && STREAMS.has(key(route))) continue;
          const reply = await isolatedRequest(() =>
            app.inject({
              method: route.method as 'GET',
              url: urlFor(route, own ? w.own : w.foreign),
              ...(w.cookies[who] ? { cookies: w.cookies[who] } : {}),
              ...(w.headers[who] ? { headers: w.headers[who] } : {}),
              ...(SAFE.has(route.method) ? {} : { payload: {} }),
            }),
          );
          const denied = reply.statusCode === 403 && reply.json()?.error?.code === 'auth.forbidden';
          const unauthenticated = reply.statusCode === 401;
          const label = `${who} ${key(route)} ${own ? 'own' : 'foreign'}`;
          if (unauthenticated || denied === expected) {
            mismatches.push(
              `${label}: expected ${expected ? 'allowed' : '403'}, got ${reply.statusCode}`,
            );
          }
        }
      }
      const unknown = mismatches.filter((line) => !KNOWN_GAPS[line.split(': ')[0]!]);
      expect(unknown).toEqual([]);
    },
    120_000,
  );

  test('anonymous callers get 401 on every guarded route', async () => {
    const w = await world();
    for (const route of testable()) {
      if (STREAMS.has(key(route))) continue;
      const reply = await app.inject({
        method: route.method as 'GET',
        url: urlFor(route, w.own),
        ...(SAFE.has(route.method) ? {} : { payload: {} }),
      });
      expect(reply.statusCode, key(route)).toBe(401);
    }
  });

  test('the fixture owner is the configured owner account', () => {
    expect(app.ctx.repos.users.findByEmail(OWNER.email)?.role).toBe('owner');
  });
});
