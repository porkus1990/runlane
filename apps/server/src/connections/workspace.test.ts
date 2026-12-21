import { test, expect } from 'vitest';
import { checkWorkspace, workspaceConfig } from './workspace.ts';
const config = { tenant: 'demo', email: 'alex@example.org' };
const token = 'synthetic-key';
test.each([
  ['linear', 'api.linear.app', { data: { viewer: { id: '1' } } }],
  ['sentry', 'sentry.io', [{ id: 'org' }]],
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
    expect((await checkWorkspace(type, token, config, fetcher)).code).toBe('ok');
    expect(seen[0]?.origin).toBe('https://' + host);
    expect(
      (await checkWorkspace(type, token, config, async () => new Response(null, { status: 401 })))
        .code,
    ).toBe('invalid_token');
    expect(
      (await checkWorkspace(type, token, config, async () => Response.json({ errors: ['denied'] })))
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
