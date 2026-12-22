import { test, expect } from 'vitest';
import { checkWorkspace, workspaceConfig } from './workspace.ts';
const config = { tenant: 'demo', email: 'alex@example.org' };
const sentry = {
  organization: 'demo-org',
  sentryProject: 'frontend',
  project: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
};
const token = 'synthetic-key';
test.each([
  ['linear', 'api.linear.app', { data: { viewer: { id: '1' } } }],
  ['sentry', 'sentry.io', { id: '32', slug: 'frontend' }],
  ['notion', 'api.notion.com', { id: '1' }],
  ['googledrive', 'www.googleapis.com', { user: { permissionId: '1' } }],
  ['jira', 'demo.atlassian.net', { accountId: '1' }],
  ['n8n', 'demo.app.n8n.cloud', { data: [] }],
] as const)(
  '%s verifies the right cloud API without following redirects',
  async (type, host, payload) => {
    const seen: URL[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      seen.push(new URL(String(input)));
      const headers = new Headers(init?.headers);
      expect(init?.redirect).toBe('error');
      expect(headers.get(type === 'n8n' ? 'X-N8N-API-KEY' : 'Authorization')).toBe(
        type === 'linear' || type === 'n8n'
          ? token
          : type === 'jira'
            ? 'Basic ' + Buffer.from(config.email + ':' + token).toString('base64')
            : 'Bearer ' + token,
      );
      expect(init?.method).toBe(type === 'linear' ? 'POST' : 'GET');
      return Response.json(payload);
    };
    const target = type === 'sentry' ? sentry : config;
    expect((await checkWorkspace(type, token, target, fetcher)).code).toBe('ok');
    expect(seen[0]?.origin).toBe('https://' + host);
    if (type === 'sentry') expect(seen[0]?.pathname).toBe('/api/0/projects/demo-org/frontend/');
    expect(
      (await checkWorkspace(type, token, target, async () => new Response(null, { status: 401 })))
        .code,
    ).toBe('invalid_token');
    expect(
      (await checkWorkspace(type, token, target, async () => Response.json({ errors: ['denied'] })))
        .code,
    ).not.toBe('ok');
  },
);
test('only a tenant label can be stored, no user supplied destination or secret in public config', () => {
  for (const type of ['n8n', 'jira']) {
    expect(() => workspaceConfig(type, { tenant: 'invalid.example.org' })).toThrow();
    expect(workspaceConfig(type, { ...config, token })).not.toHaveProperty('token');
  }
});
test('Sentry requires a bound project and rejects a different provider project', async () => {
  expect(() =>
    workspaceConfig('sentry', { ...sentry, organization: 'foreign.example.org' }),
  ).toThrow();
  expect(() => workspaceConfig('sentry', { ...sentry, token })).toThrow();
  expect(
    (
      await checkWorkspace('sentry', token, {}, async () => {
        throw new Error('unbound Sentry made a request');
      })
    ).code,
  ).toBe('unexpected');
  expect(
    (
      await checkWorkspace('sentry', token, sentry, async () =>
        Response.json({ id: '33', slug: 'foreign' }),
      )
    ).code,
  ).toBe('unexpected');
});
