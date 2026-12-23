import { describe, expect, test } from 'vitest';
import { createGithubProvider, signWebhook, verifyGithubSignature } from './github.ts';
import { fetchWithRetry, rateLimitWaitMs } from './retry.ts';

/** Answers from a queue; records the pauses that would have been slept. */
function script(...answers: (Response | Error)[]) {
  const queue = [...answers];
  const sleeps: number[] = [];
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    const next = queue.shift() ?? new Response('{}', { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  const retry = {
    sleep: async (ms: number) => void sleeps.push(ms),
    random: () => 0.5,
    now: () => 1_000_000,
  };
  return { fetcher, retry, sleeps, calls: () => calls };
}

const status = (code: number, headers: Record<string, string> = {}) =>
  new Response('{}', { status: code, headers });

describe('fetchWithRetry', () => {
  test('repeats a GET after 5xx and network errors, at most three times', async () => {
    const s = script(status(502), new TypeError('down'), status(503), status(200));
    const response = await fetchWithRetry('GET', () => s.fetcher('x'), s.retry);
    expect(response.status).toBe(200);
    expect(s.calls()).toBe(4);
    // Exponential with jitter 0.75 (random 0.5): 375, 750, 1500.
    expect(s.sleeps).toEqual([375, 750, 1500]);
    const failing = script(status(500), status(500), status(500), status(500), status(200));
    expect((await fetchWithRetry('GET', () => failing.fetcher('x'), failing.retry)).status).toBe(
      500,
    );
    expect(failing.calls()).toBe(4);
  });

  test('never repeats a write', async () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      const s = script(status(500), status(200));
      expect((await fetchWithRetry(method, () => s.fetcher('x'), s.retry)).status).toBe(500);
      expect(s.calls()).toBe(1);
    }
    const down = script(new TypeError('down'));
    await expect(fetchWithRetry('POST', () => down.fetcher('x'), down.retry)).rejects.toThrow();
    expect(down.calls()).toBe(1);
  });

  test('sleeps Retry-After up to the limit and reports longer waits instead', async () => {
    const short = script(status(429, { 'retry-after': '2' }), status(200));
    expect((await fetchWithRetry('GET', () => short.fetcher('x'), short.retry)).status).toBe(200);
    expect(short.sleeps).toEqual([2000]);

    const long = script(status(429, { 'retry-after': '120' }), status(200));
    const response = await fetchWithRetry('GET', () => long.fetcher('x'), long.retry);
    expect(response.status).toBe(429);
    expect(long.sleeps).toEqual([]);
    expect(rateLimitWaitMs(response, 0)).toBe(120_000);

    const raised = script(status(429, { 'retry-after': '120' }), status(200));
    const ok = await fetchWithRetry('GET', () => raised.fetcher('x'), {
      ...raised.retry,
      maxWaitMs: 300_000,
    });
    expect(ok.status).toBe(200);
  });

  test('reads x-ratelimit-reset only for an exhausted 403', () => {
    const reset = String(1_060);
    const limited = status(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset });
    expect(rateLimitWaitMs(limited, 1_000_000)).toBe(60_000);
    expect(rateLimitWaitMs(status(403), 0)).toBeNull();
    expect(rateLimitWaitMs(status(404), 0)).toBeNull();
  });
});

const repo = { owner: 'octo', name: 'demo' };
const issue = (number: number, extra: object = {}) => ({
  number,
  title: `T${number}`,
  body: '',
  state: 'open',
  labels: [],
  html_url: `https://github.com/octo/demo/issues/${number}`,
  updated_at: `2026-12-0${number % 9}T10:00:00Z`,
  ...extra,
});

/** A GitHub issues endpoint with `total` issues, 100 per page, honouring ETag and `since`. */
function host(total: number, etag = '"v1"') {
  const seen: { url: URL; headers: Headers }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    seen.push({ url, headers });
    if (headers.get('if-none-match') === etag) return new Response(null, { status: 304 });
    const page = Number(url.searchParams.get('page') ?? '1');
    const from = (page - 1) * 100;
    const items = Array.from({ length: Math.max(0, Math.min(100, total - from)) }, (_, i) =>
      issue(from + i + 1),
    );
    const more = from + 100 < total;
    const next = new URL(url);
    next.searchParams.set('page', String(page + 1));
    return new Response(JSON.stringify(items), {
      status: 200,
      headers: { etag, ...(more ? { link: `<${next}>; rel="next"` } : {}) },
    });
  }) as typeof fetch;
  return { seen, provider: createGithubProvider({ token: 'tok', fetcher }) };
}

describe('github issues', () => {
  test('sends the API version header and since', async () => {
    const h = host(3);
    await h.provider.syncIssues!(repo, { state: 'all', since: '2026-12-01T00:00:00Z' });
    expect(h.seen[0]!.headers.get('x-github-api-version')).toBe('2022-11-28');
    expect(h.seen[0]!.url.searchParams.get('since')).toBe('2026-12-01T00:00:00Z');
  });

  test('304 Not Modified when the ETag still matches', async () => {
    const h = host(3);
    const first = await h.provider.syncIssues!(repo, {});
    expect(first).toMatchObject({ notModified: false, etag: '"v1"', loaded: 3 });
    const again = await h.provider.syncIssues!(repo, { etag: first.etag });
    expect(again).toMatchObject({ notModified: true, issues: [], truncated: false });
    expect(h.seen[1]!.headers.get('if-none-match')).toBe('"v1"');
    const changed = await h.provider.syncIssues!(repo, { etag: '"old"' });
    expect(changed.notModified).toBe(false);
  });

  test('truncation is reported and the next call continues at the page', async () => {
    const h = host(250);
    const first = await h.provider.syncIssues!(repo, { maxPages: 2 });
    expect(first).toMatchObject({ truncated: true, nextPage: 3, loaded: 200 });
    expect(first.issues).toHaveLength(200);
    const rest = await h.provider.syncIssues!(repo, { page: first.nextPage! });
    expect(rest).toMatchObject({ truncated: false, nextPage: null, loaded: 50 });
    expect(rest.issues[0]!.number).toBe(201);
  });

  test('filters pull requests', async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify([issue(1), issue(2, { pull_request: {} })]))) as typeof fetch;
    const provider = createGithubProvider({ token: 't', fetcher });
    expect((await provider.syncIssues!(repo, {})).issues.map((i) => i.number)).toEqual([1]);
  });

  test('a rate limit carries the time to wait; writes are not repeated', async () => {
    const s = script(status(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1300' }));
    const provider = createGithubProvider({ token: 't', fetcher: s.fetcher, retry: s.retry });
    await expect(provider.listIssues(repo)).rejects.toMatchObject({
      code: 'rate_limited',
      retry_after_ms: 300_000,
    });
    const w = script(status(500), status(200));
    const writer = createGithubProvider({ token: 't', fetcher: w.fetcher, retry: w.retry });
    await expect(writer.commentIssue(repo, 1, 'x')).rejects.toMatchObject({ code: 'rejected' });
    expect(w.calls()).toBe(1);
  });

  test('retries a read after 5xx', async () => {
    const s = script(status(502), new Response('[]', { status: 200 }));
    const provider = createGithubProvider({ token: 't', fetcher: s.fetcher, retry: s.retry });
    expect(await provider.listIssues(repo)).toEqual([]);
    expect(s.calls()).toBe(2);
  });
});

describe('github webhook signature', () => {
  test('stays strict', () => {
    const body = Buffer.from('{"a":1}');
    const good = { headers: { 'x-hub-signature-256': signWebhook('s', body) }, body };
    expect(verifyGithubSignature('s', good)).toBe(true);
    expect(
      verifyGithubSignature('s', {
        ...good,
        headers: { 'x-hub-signature-256': signWebhook('x', body) },
      }),
    ).toBe(false);
    expect(verifyGithubSignature('s', { ...good, headers: {} })).toBe(false);
  });
});
