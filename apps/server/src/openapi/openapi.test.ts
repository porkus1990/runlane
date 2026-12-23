import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { isDeprecatedAlias, rewriteVersionedUrl } from '../api-version.ts';
import { routeClass } from '../auth/access.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { apiRoutes, type RouteEntry } from './build.ts';
import { breakingChanges } from './contract.ts';
import { BASELINE_FILE, generateOpenApi, OPENAPI_FILE } from './generate.ts';

// Loose view of the document; the tests only walk and cut it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;
let app: FastifyInstance;
let cookies: Record<string, string>;
const routes: RouteEntry[] = [];

beforeAll(async () => {
  app = await createTestApp({}, undefined, undefined, undefined, (route: RouteOptions) => {
    for (const method of [route.method].flat())
      routes.push({ method, url: route.url, config: (route.config ?? {}) as RouteEntry['config'] });
  });
  cookies = await loginOwner(app);
});
afterAll(() => app.close());

describe('version alias', () => {
  test('rewriteUrl strips only the exact /api/v1 segment', () => {
    expect(rewriteVersionedUrl('/api/v1/cards?x=1')).toBe('/api/cards?x=1');
    expect(rewriteVersionedUrl('/api/v1')).toBe('/api');
    expect(rewriteVersionedUrl('/api/v10/cards')).toBe('/api/v10/cards');
    expect(rewriteVersionedUrl('/api/cards')).toBe('/api/cards');
  });

  test('the unversioned path answers with Deprecation and a successor Link', async () => {
    const response = await app.inject({ url: '/api/projects', cookies });
    expect(response.statusCode).toBe(200);
    expect(response.headers.deprecation).toBe('true');
    expect(response.headers.link).toBe('</api/v1/projects>; rel="successor-version"');
  });

  test('the versioned path works and carries no Deprecation header', async () => {
    const response = await app.inject({ url: '/api/v1/projects', cookies });
    expect(response.statusCode).toBe(200);
    expect(response.headers.deprecation).toBeUndefined();
  });

  test('both paths behave the same for every kind of caller', async () => {
    for (const path of ['/projects', '/cards', '/team', '/api-tokens', '/auth/me']) {
      for (const who of [{ cookies }, {}, { headers: { authorization: 'Bearer wb_nope' } }]) {
        const a = await app.inject({ url: '/api' + path, ...who });
        const b = await app.inject({ url: '/api/v1' + path, ...who });
        expect(b.statusCode, path).toBe(a.statusCode);
        const { request_id: _a, ...left } = a.json();
        const { request_id: _b, ...right } = b.json();
        expect(right, path).toEqual(left);
      }
    }
    expect((await app.inject({ url: '/api/v1/projects' })).statusCode).toBe(401);
  });

  test('an unknown versioned path is a 404 in the common error format', async () => {
    const response = await app.inject({ url: '/api/v1/zz-missing', cookies });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('common.not_found');
  });

  test('paths that external systems configured are not marked deprecated', () => {
    for (const url of [
      '/api/webhooks/github/abc',
      '/api/runners/ws',
      '/api/events',
      '/api/mcp',
      '/api/auth/oidc/callback?code=x',
      '/api/google/callback?code=x',
      '/api/plugin-token',
    ])
      expect(isDeprecatedAlias(url), url).toBe(false);
    expect(isDeprecatedAlias('/api/cards')).toBe(true);
  });

  test('the webhook path is unchanged and reachable under both prefixes', async () => {
    const old = await app.inject({
      method: 'POST',
      url: '/api/webhooks/github/missing',
      payload: {},
    });
    const next = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/github/missing',
      payload: {},
    });
    expect(old.statusCode).toBe(next.statusCode);
    expect(old.statusCode).not.toBe(401);
    expect(old.headers.deprecation).toBeUndefined();
  });
});

describe('OpenAPI document', () => {
  test('is served to a logged-in account only, under /api/v1', async () => {
    expect((await app.inject({ url: '/api/v1/openapi.json' })).statusCode).toBe(401);
    const response = await app.inject({ url: '/api/v1/openapi.json', cookies });
    expect(response.statusCode).toBe(200);
    expect(response.json().openapi).toBe('3.1.0');
  });

  test('lists every /api route of the route table (the one the matrix checks)', async () => {
    const doc = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const missing = apiRoutes(routes)
      .filter((route) => {
        const path = route.url.replace(/^\/api/, '').replace(/:(\w+)/g, '{$1}');
        return !doc.paths[path]?.[route.method.toLowerCase()];
      })
      .map((route) => `${route.method} ${route.url}`);
    expect(missing).toEqual([]);
    for (const route of apiRoutes(routes))
      expect(routeClass(route.method, route.url, route.config)).toBeTruthy();
  });

  test('the checked-in document is current (run `pnpm openapi:generate`)', async () => {
    const { text } = await generateOpenApi();
    expect(readFileSync(OPENAPI_FILE, 'utf8') === text).toBe(true);
  });
});

describe('route documentation', () => {
  test('every /api route is named in a page of docs/api', () => {
    const dir = dirname(OPENAPI_FILE);
    const text = readdirSync(dir)
      .filter((file) => file.endsWith('.md'))
      .map((file) => readFileSync(join(dir, file), 'utf8'))
      .join('\n');
    const undocumented = [...new Set(apiRoutes(routes).map((route) => route.url))].filter(
      (url) => !text.includes(url),
    );
    expect(undocumented).toEqual([]);
  });
});

describe('contract against the baseline', () => {
  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Doc;

  test('the current document keeps everything the baseline promises', async () => {
    const { document } = await generateOpenApi();
    expect(breakingChanges(baseline, document)).toEqual([]);
  });

  test('a removed route, status code or property is detected', async () => {
    const { document } = await generateOpenApi();
    const copy = structuredClone(document) as Doc;
    delete copy.paths['/projects'].get;
    delete copy.paths['/api-tokens'].post.responses['201'];
    delete copy.paths['/api-tokens'].post.requestBody.content['application/json'].schema.properties
      .name;
    const found = breakingChanges(document, copy);
    expect(found.length).toBe(3);
    expect(found.join('\n')).toContain('/paths//projects/get');
    expect(found.join('\n')).toContain('/properties/name');
  });

  test('added fields and routes are not a break', async () => {
    const { document } = await generateOpenApi();
    const copy = structuredClone(document) as Doc;
    copy.paths['/zz-new'] = { get: { responses: {} } };
    copy.paths['/projects'].get.responses['418'] = {};
    expect(breakingChanges(document, copy)).toEqual([]);
  });
});
