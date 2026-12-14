import { expect, test } from 'vitest';
import { checkGitea } from './check-gitea.ts';
import { checkGitlab } from './check-gitlab.ts';

/** Fake HTTP: status (and body) by `METHOD path`. */
function fake(answers: Record<string, number | readonly [number, unknown]>) {
  const urls: string[] = [];
  const fetcher = (async (input: string, init: RequestInit) => {
    urls.push(input);
    const path = input.replace(/^https:\/\/git\.example\.org\/api\/v[14]/, '');
    const answer = answers[`${init.method} ${path}`] ?? 404;
    const [status, body] = typeof answer === 'number' ? [answer, {}] : answer;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { urls, fetcher };
}

const options = { baseUrl: 'https://git.example.org', repository: 'me/demo' };

test('gitea: all rights', async () => {
  const { fetcher, urls } = fake({
    'GET /user': 200,
    'GET /repos/me/demo': 200,
    'POST /repos/me/demo/branches': 422,
    'POST /repos/me/demo/issues': 422,
  });
  const outcome = await checkGitea('t', options, fetcher);
  expect(outcome.code).toBe('ok');
  expect(outcome.scopes).toEqual(['user:read', 'repository:write', 'issue:write']);
  expect(urls.every((u) => u.startsWith('https://git.example.org/api/v1/'))).toBe(true);
});

test('gitea: read-only token', async () => {
  const { fetcher } = fake({
    'GET /user': 200,
    'GET /repos/me/demo': 200,
    'GET /repos/me/demo/issues?limit=1': 200,
    'POST /repos/me/demo/branches': 403,
    'POST /repos/me/demo/issues': 403,
  });
  const outcome = await checkGitea('t', options, fetcher);
  expect(outcome.code).toBe('missing_permissions');
  expect(outcome.missing.map((m) => [m.permission, m.granted])).toEqual([
    ['repository', 'read'],
    ['issue', 'read'],
  ]);
});

test.each([
  [401, 'invalid_token'],
  [302, 'unexpected'],
  [429, 'rate_limited'],
])('HTTP %i → %s', async (status, code) => {
  for (const check of [checkGitea, checkGitlab]) {
    const answers = { 'GET /user': status, 'GET /personal_access_tokens/self': status };
    expect((await check('t', options, fake(answers).fetcher)).code).toBe(code);
  }
});

test('gitlab: scopes and repository', async () => {
  const self = (scopes: string[]) =>
    ({ 'GET /personal_access_tokens/self': [200, { scopes }] }) as const;
  expect((await checkGitlab('t', options, fake(self(['read_api'])).fetcher)).missing).toEqual([
    { permission: 'api', needed: 'write', granted: 'read' },
  ]);
  expect((await checkGitlab('t', options, fake(self(['api'])).fetcher)).code).toBe(
    'repository_not_found',
  );
  const all = { ...self(['api']), 'GET /projects/me%2Fdemo': 200 };
  expect((await checkGitlab('t', options, fake(all).fetcher)).code).toBe('ok');
});
