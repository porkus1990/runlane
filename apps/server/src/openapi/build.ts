/**
 * OpenAPI 3.1 document built from the real Fastify route table (HA-1). The routes come from the
 * `onRoute` hook (the same list `route-matrix.test.ts` checks), so no route can be forgotten;
 * the permission class comes from `routeClass()`; bodies and answers from `schemas.ts`.
 * `z.toJSONSchema` (Zod 4) does the conversion, no extra dependency.
 */
import { z } from 'zod';
import { routeClass, type RouteClass } from '../auth/access.ts';
import { API_VERSION_PREFIX } from '../api-version.ts';
import { ROUTE_SCHEMAS } from './schemas.ts';

export interface RouteEntry {
  method: string;
  url: string;
  config: { public?: boolean; ownerOnly?: boolean; sessionOnly?: boolean; scopes?: string[] };
}

/** Who may call a route, in words (German; the documents are German). */
export const CLASS_DESCRIPTION: Record<RouteClass, string> = {
  public: 'ohne Anmeldung (eigener Schutz, siehe Beschreibung der Route)',
  personal: 'jedes angemeldete Konto, nur für das eigene Konto',
  shared: 'jedes angemeldete Konto; die Liste enthält nur sichtbare Projekte',
  runner: 'Runner-Token',
  worker: 'projektgebundenes Token mit Schreibrecht',
  read: 'Mitglied des Projekts (jede Rolle)',
  comment: 'Projektrolle Entwickler, Prüfer oder Leitung',
  develop: 'Projektrolle Entwickler oder Leitung',
  manage: 'Projektrolle Leitung',
  review: 'Projektrolle Prüfer oder Leitung',
  owner: 'nur Besitzer (angemeldete Sitzung)',
  session: 'nur angemeldeter Browser, kein API-Token',
  global: 'Besitzer und Token ohne Projektbindung',
};

const jsonSchema = (schema: z.ZodType, io: 'input' | 'output', prefix: string, defs: Defs) => {
  const raw = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io,
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  delete raw['$schema'];
  const own = raw['$defs'] as Record<string, unknown> | undefined;
  delete raw['$defs'];
  let text = JSON.stringify(raw);
  for (const [name, def] of Object.entries(own ?? {})) {
    const unique = `${prefix}_${name}`;
    defs[unique] = def;
    text = text.replaceAll(`"#/$defs/${name}"`, `"#/components/schemas/${unique}"`);
  }
  return JSON.parse(text) as unknown;
};
type Defs = Record<string, unknown>;

const GENERIC = { type: 'object', additionalProperties: true } as const;

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const ERRORS = {
  '400': errorResponse('Ungültige Eingabe (`common.validation`).'),
  '401': errorResponse('Nicht angemeldet (`auth.required`).'),
  '403': errorResponse('Keine Berechtigung (`auth.forbidden`).'),
  '404': errorResponse('Nicht gefunden (`common.not_found`).'),
  '429': errorResponse('Zu viele Anfragen (`common.rate_limited`).'),
} as const;

export function routeKey(route: { method: string; url: string }) {
  return `${route.method} ${route.url}`;
}

/** Routes under `/api/` only; probes (`/health`, `/ready`, `/metrics`) are outside the contract. */
export function apiRoutes(routes: RouteEntry[]): RouteEntry[] {
  const seen = new Set<string>();
  return routes
    .filter((route) => route.url.startsWith('/api/') && route.method !== 'HEAD')
    .filter((route) => !seen.has(routeKey(route)) && seen.add(routeKey(route)))
    .sort(
      (a, b) =>
        routeKey({ ...a, method: '' }).localeCompare(routeKey({ ...b, method: '' })) ||
        a.method.localeCompare(b.method),
    );
}

const tagOf = (url: string) => url.split('/')[2] ?? 'api';
const operationId = (method: string, url: string) =>
  (
    method.toLowerCase() +
    url.replace(/^\/api/, '').replace(/[/:.-]+(\w)/g, (_m, c: string) => c.toUpperCase())
  ).replace(/\W/g, '');

export interface BuildResult {
  document: Record<string, unknown>;
  /** Routes without a body/answer schema: listed with a generic object. */
  generic: string[];
}

export function buildOpenApi(routes: RouteEntry[], version: string): BuildResult {
  const defs: Defs = {};
  const paths: Record<string, Record<string, unknown>> = {};
  const generic: string[] = [];
  const tags = new Set<string>();

  for (const route of apiRoutes(routes)) {
    const cls = routeClass(route.method, route.url, route.config);
    const entry = ROUTE_SCHEMAS[routeKey(route)];
    const id = operationId(route.method, route.url);
    const hasBody = ['POST', 'PUT', 'PATCH'].includes(route.method);
    const params = [...route.url.matchAll(/:(\w+)/g)].map((m) => ({
      name: m[1],
      in: 'path',
      required: true,
      schema: { type: 'string' },
    }));
    const queryProps = entry?.query
      ? (jsonSchema(entry.query, 'input', id + '_q', defs) as {
          properties?: Record<string, unknown>;
          required?: string[];
        })
      : undefined;
    const parameters = [
      ...params,
      ...Object.entries(queryProps?.properties ?? {}).map(([name, schema]) => ({
        name,
        in: 'query',
        required: queryProps?.required?.includes(name) ?? false,
        schema,
      })),
    ];
    const success = entry?.response ?? { status: 200, schema: undefined };
    if (!entry?.response || (hasBody && !entry.body)) generic.push(routeKey(route));
    const responses: Record<string, unknown> = {
      [String(success.status)]:
        success.status === 204
          ? { description: 'Erfolg ohne Inhalt.' }
          : {
              description: 'Erfolg.',
              content: {
                'application/json': {
                  schema: success.schema
                    ? jsonSchema(success.schema, 'output', id + '_r', defs)
                    : GENERIC,
                },
              },
            },
    };
    if (cls !== 'public') Object.assign(responses, { '401': ERRORS['401'], '403': ERRORS['403'] });
    if (hasBody || queryProps) responses['400'] = ERRORS['400'];
    if (params.length > 0) responses['404'] = ERRORS['404'];
    if (cls === 'public') responses['429'] = ERRORS['429'];

    const tag = tagOf(route.url);
    tags.add(tag);
    const path = route.url.replace(/^\/api/, '').replace(/:(\w+)/g, '{$1}');
    (paths[path] ??= {})[route.method.toLowerCase()] = {
      operationId: id,
      tags: [tag],
      summary: entry?.summary ?? `${route.method} ${route.url}`,
      description: `Rolle: ${CLASS_DESCRIPTION[cls]}.`,
      'x-runlane-class': cls,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(hasBody
        ? {
            requestBody: {
              required: !!entry?.body,
              content: {
                'application/json': {
                  schema: entry?.body ? jsonSchema(entry.body, 'input', id + '_b', defs) : GENERIC,
                },
              },
            },
          }
        : {}),
      responses,
    };
  }

  const document = {
    openapi: '3.1.0',
    info: {
      title: 'Runlane API',
      version,
      description:
        'Versionierte API unter `/api/v1`. Der Pfad `/api/...` ist ein veralteter Alias (Header `Deprecation`). Fehlerformat: `{ "error": { "code", "message", "details"? }, "request_id" }`.',
      license: { name: 'MIT', identifier: 'MIT' },
    },
    servers: [{ url: API_VERSION_PREFIX }],
    tags: [...tags].sort().map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        session: { type: 'apiKey', in: 'cookie', name: 'session' },
        bearer: { type: 'http', scheme: 'bearer' },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', description: '`<bereich>.<name>`, stabil.' },
                message: { type: 'string', description: 'Deutscher Text.' },
                details: {},
              },
            },
            request_id: { type: 'string', description: 'Entspricht dem Header `X-Request-Id`.' },
          },
        },
        ...Object.fromEntries(Object.entries(defs).sort(([a], [b]) => a.localeCompare(b))),
      },
    },
    security: [{ session: [] }, { bearer: [] }],
  };
  return { document, generic };
}
