/** Conformance and behaviour tests of the `git-issues` connector over the fake provider (no real host). */
import { describe, expect, it } from 'vitest';
import {
  createFakeProvider,
  ProviderError,
  signWebhook,
  type FakeGitProvider,
  type IssueInfo,
  type IssueSyncOptions,
  type IssueSyncPage,
} from '@runlane/providers';
import {
  SyncError,
  capabilityMismatches,
  type ConnectorContext,
  type ContractOp,
  type ContractSystem,
  type InjectedFailure,
} from '@runlane/sync-sdk';
import { runConnectorContract } from '@runlane/sync-sdk/conformance';
import {
  boardIdOf,
  createGitIssuesFactory,
  memoryStateStore,
  versionOf,
  repoStateKey,
  gitIssuesConfigSchema,
  type GitIssuesStateStore,
} from './git-issues.ts';

const SECRET = 'webhook-secret-for-tests';
const BOARD = 'octo/demo';
const REPO = { owner: 'octo', name: 'demo' };

/** Steering handle on a fake provider; failures and hangs are injected into the provider calls. */
function contractSystem(provider: FakeGitProvider): ContractSystem & { wrap(): void } {
  let boards = 0;
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const tick = () => new Date((clock += 1000)).toISOString();
  const failures = new Map<ContractOp, InjectedFailure[]>();
  const hangs = new Set<ContractOp>();
  const calls = new Map<ContractOp, number>();

  async function gate(op: ContractOp): Promise<void> {
    calls.set(op, (calls.get(op) ?? 0) + 1);
    if (hangs.delete(op)) await new Promise<never>(() => {});
    const failure = failures.get(op)?.shift();
    if (!failure) return;
    const text = failure.leak ? `upstream said ${failure.leak}` : 'upstream failure';
    switch (failure.kind) {
      case 'rate_limited':
        throw new ProviderError('rate_limited', text, 429, failure.retryAfterMs ?? 0);
      case 'unauthorized':
        throw new ProviderError('unauthorized', text, 401);
      case 'not_found':
        throw new ProviderError('not_found', text, 404);
      case 'transient':
        throw new ProviderError('network', text);
      default:
        throw new ProviderError('rejected', text, 422);
    }
  }

  return {
    wrap() {
      const { listRepos, listIssues, createIssue, updateIssue, commentIssue } = provider;
      // The probe reads through the same calls: an injected probe failure takes the next one.
      const op = (other: ContractOp): ContractOp =>
        failures.get('probe')?.length ? 'probe' : other;
      provider.listRepos = async (o) => (await gate(op('listBoards')), listRepos(o));
      provider.listIssues = async (r, o) => (await gate(op('pull')), listIssues(r, o));
      provider.createIssue = async (r, i) => (await gate('push'), createIssue(r, i));
      provider.updateIssue = async (r, n, p) => (await gate('push'), updateIssue(r, n, p));
      provider.commentIssue = async (r, n, b) => (await gate('addComment'), commentIssue(r, n, b));
    },
    reset() {
      failures.clear();
      hangs.clear();
    },
    seedBoards(count) {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        boards += 1;
        const repo = { owner: 'octo', name: `repo-${String(boards).padStart(4, '0')}` };
        provider.addRepo(repo);
        ids.push(boardIdOf(repo));
      }
      return ids;
    },
    seedItems(boardId, count) {
      const [owner, name] = boardId.split('/') as [string, string];
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const number = provider.issues.length + 1;
        provider.issues.push({
          repo: boardId.toLowerCase(),
          number,
          title: `Item ${i}`,
          body: '',
          state: 'open',
          labels: [],
          url: `https://example.org/${owner}/${name}/issues/${number}`,
          updated_at: tick(),
          comments: [],
        });
        ids.push(String(number));
      }
      return ids;
    },
    updateItem(boardId, externalId, fields) {
      const issue = provider.issues.find(
        (x) => x.repo === boardId.toLowerCase() && String(x.number) === externalId,
      )!;
      Object.assign(issue, fields, { updated_at: tick() });
    },
    deleteItem(boardId, externalId) {
      const at = provider.issues.findIndex(
        (x) => x.repo === boardId.toLowerCase() && String(x.number) === externalId,
      );
      provider.issues.splice(at, 1);
    },
    itemCount: (boardId) => provider.issues.filter((x) => x.repo === boardId.toLowerCase()).length,
    failNext(op, failure) {
      failures.set(op, [...(failures.get(op) ?? []), failure]);
    },
    hangNext: (op) => void hangs.add(op),
    callCount: (op) => calls.get(op) ?? 0,
  };
}

function subject(config: unknown, store: GitIssuesStateStore = memoryStateStore()) {
  const provider = createFakeProvider({ webhookSecret: SECRET });
  const system = contractSystem(provider);
  system.wrap();
  const factory = createGitIssuesFactory({ providerFor: () => provider, store });
  return { provider, system, connector: factory.create(config) };
}

describe('git-issues connector contract', () => {
  runConnectorContract((config) => subject(config), {
    config: { comments: true },
    invalidConfig: { provider: 'gitea' },
    reportsDeletions: false,
    webhook: {
      valid: {
        headers: { 'x-hub-signature-256': signWebhook(SECRET, '{"zen":"ok"}') },
        body: '{"zen":"ok"}',
        secret: SECRET,
      },
      invalid: {
        headers: { 'x-hub-signature-256': 'sha256=00' },
        body: '{"zen":"ok"}',
        secret: SECRET,
      },
    },
  });
});

describe('git-issues connector', () => {
  const ctxOf = (over: Partial<ConnectorContext> = {}): ConnectorContext => ({
    fetch: () => Promise.reject(new Error('no network')),
    credentials: { token: 'ghp_example_token_value' },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    now: () => new Date('2026-12-17T10:00:00Z'),
    signal: new AbortController().signal,
    ...over,
  });
  const info = (number: number, updated_at: string, over: Partial<IssueInfo> = {}): IssueInfo => ({
    number,
    title: `T${number}`,
    body: '',
    state: 'open',
    labels: [],
    url: `https://github.com/octo/demo/issues/${number}`,
    updated_at,
    ...over,
  });
  const page = (over: Partial<IssueSyncPage> = {}): IssueSyncPage => ({
    issues: [],
    notModified: false,
    etag: null,
    truncated: false,
    nextPage: null,
    loaded: 0,
    ...over,
  });

  function syncSubject(config: unknown = {}) {
    const s = subject({ repositories: [REPO], ...(config as object) });
    const calls: IssueSyncOptions[] = [];
    let answer: (o: IssueSyncOptions) => IssueSyncPage | Error = () => page();
    s.provider.syncIssues = async (_r, o = {}) => {
      calls.push(o);
      const next = answer(o);
      if (next instanceof Error) throw next;
      return next;
    };
    return { ...s, calls, answer: (fn: typeof answer) => (answer = fn) };
  }

  it('describes capabilities per host and validates the configuration', () => {
    const github = subject({}).connector;
    expect(github.describe().capabilities).toEqual(['pull', 'push', 'comments', 'webhook']);
    expect(capabilityMismatches(github)).toEqual([]);
    const gitea = subject({ provider: 'gitea', base_url: 'https://git.example.org' }).connector;
    expect(gitea.describe().capabilities).toEqual(['pull', 'push', 'comments']);
    expect(capabilityMismatches(gitea)).toEqual([]);
    expect(
      gitIssuesConfigSchema.safeParse({ repositories: [{ owner: '..', name: 'x' }] }).success,
    ).toBe(false);
    expect(gitIssuesConfigSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('lists the configured repositories as boards, one each, without asking the host', async () => {
    const s = subject({ repositories: [REPO, { owner: 'octo', name: 'other' }] });
    const result = await s.connector.listBoards({ cursor: null }, ctxOf());
    expect(result.boards.map((b) => b.boardId)).toEqual(['octo/demo', 'octo/other']);
    expect(s.system.callCount('listBoards')).toBe(0);
  });

  it('first pass is full, then incremental with the ETag of that request, then 304', async () => {
    const s = syncSubject();
    const ctx = ctxOf();
    s.answer(() => page({ issues: [info(1, '2026-12-17T09:30:00Z')], loaded: 1 }));
    let result = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctx);
    expect(result.items.map((i) => i.externalId)).toEqual(['1']);
    expect(s.calls[0]).not.toHaveProperty('since');
    expect(result.nextCursor).toBeNull();

    // Second run: the engine hint is later than our own cursor, the older one is used.
    s.answer(() => page({ issues: [info(2, '2026-12-17T10:02:00Z')], etag: '"a"', loaded: 1 }));
    const hint = '2026-12-17T09:59:30.000Z';
    result = await s.connector.pull({ boardId: BOARD, cursor: null, since: hint }, ctx);
    expect(s.calls[1]).toMatchObject({ since: '2026-12-17T09:59:00.000Z' });
    expect(s.calls[1]).not.toHaveProperty('etag');
    expect(result.items).toHaveLength(1);

    // The cursor moved to the newest change; the answer carries the ETag for it.
    s.answer(() => page({ etag: '"b"' }));
    await s.connector.pull({ boardId: BOARD, cursor: null, since: '2026-12-17T10:30:00Z' }, ctx);
    expect(s.calls[2]).toMatchObject({ since: '2026-12-17T10:02:00Z' });
    expect(s.calls[2]).not.toHaveProperty('etag');

    s.answer(() => page({ notModified: true, etag: '"b"' }));
    result = await s.connector.pull(
      { boardId: BOARD, cursor: null, since: '2026-12-17T10:30:00Z' },
      ctx,
    );
    expect(s.calls[3]).toMatchObject({ since: '2026-12-17T10:02:00Z', etag: '"b"' });
    expect(result).toEqual({ items: [], nextCursor: null, truncated: false });
  });

  it('probes with its own conditional request and leaves the state of pull alone', async () => {
    const store = memoryStateStore();
    const provider = createFakeProvider();
    const calls: IssueSyncOptions[] = [];
    let answer = page({ etag: '"e1"' });
    provider.syncIssues = async (_r, o = {}) => {
      calls.push(o);
      return o.etag && o.etag === answer.etag ? page({ notModified: true }) : answer;
    };
    const connector = createGitIssuesFactory({ providerFor: () => provider, store }).create({
      repositories: [REPO],
    });
    const probe = async () => {
      const state = await connector.probe!(ctxOf());
      if (!state || typeof state === 'string') throw new Error('expected board states');
      return state;
    };
    const first = await probe();
    expect(first.boards).toEqual({});
    expect(await probe()).toEqual(first);
    expect(calls[1]).toMatchObject({ etag: '"e1"', since: calls[0]!.since });

    answer = page({ issues: [info(1, '2026-12-17T10:05:00Z')], etag: '"e2"' });
    const changed = await probe();
    expect(changed.revision).not.toBe(first.revision);
    expect(Object.keys(changed.boards!)).toEqual([BOARD]);
    // Asked from the newest change on, the same answer is no change.
    expect((await probe()).revision).toBe(changed.revision);
    expect(calls.at(-1)).toMatchObject({ since: '2026-12-17T10:05:00Z' });
    expect(
      store.load(
        repoStateKey(
          gitIssuesConfigSchema.parse({ repositories: [REPO] }),
          BOARD,
          'ghp_example_token_value',
        ),
      ),
    ).toBeNull();
  });

  it('a full pass is repeated after a day', async () => {
    const s = syncSubject();
    let now = Date.parse('2026-12-17T10:00:00Z');
    const ctx = ctxOf({ now: () => new Date(now) });
    const run = () =>
      s.connector.pull({ boardId: BOARD, cursor: null, since: '2026-12-17T09:00:00Z' }, ctx);
    await run();
    await run();
    expect(s.calls[1]).toHaveProperty('since');
    now += 24 * 60 * 60_000;
    await run();
    expect(s.calls[2]).not.toHaveProperty('since');
  });

  it('stops a long list after 20 pages, reports the cut and continues at the page next time', async () => {
    const s = syncSubject();
    s.answer((o) =>
      o.page === 21
        ? page({ issues: [info(2, '2026-12-17T09:31:00Z')], loaded: 40 })
        : page({
            issues: [info(1, '2026-12-17T09:30:00Z')],
            truncated: true,
            nextPage: 21,
            loaded: 2000,
          }),
    );
    const first = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctxOf());
    // 20 pages are enough for one run: the cut is reported and the next run continues at the page.
    expect(first.truncated).toBe(true);
    expect(first.nextCursor).toBeNull();
    const second = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctxOf());
    expect(s.calls[1]).toMatchObject({ page: 21 });
    expect(second.nextCursor).toBeNull();
    expect(second.items.map((i) => i.externalId)).toEqual(['2']);
  });

  it('maps a rate limit to rate_limited with the time the host named, without its text', async () => {
    const s = syncSubject();
    s.answer(() => new ProviderError('rate_limited', 'secret-ish host text', 429, 120_000));
    const error = await s.connector
      .pull({ boardId: BOARD, cursor: null, since: null }, ctxOf())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncError);
    expect((error as SyncError).kind).toBe('rate_limited');
    expect((error as SyncError).retryAfterMs).toBe(120_000);
    expect((error as SyncError).message).not.toContain('secret-ish');
  });

  it('delivers closed issues only if they were delivered open before (never creates a done card)', async () => {
    const s = syncSubject({ scope: 'all' });
    const ctx = ctxOf();
    s.answer(() =>
      page({
        issues: [
          info(1, '2026-12-17T09:00:00Z'),
          info(2, '2026-12-17T09:00:00Z', { state: 'closed' }),
        ],
        loaded: 2,
      }),
    );
    const first = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctx);
    expect(first.items.map((i) => i.externalId)).toEqual(['1']);
    s.answer(() =>
      page({
        issues: [
          info(1, '2026-12-17T09:05:00Z', { state: 'closed' }),
          info(2, '2026-12-17T09:06:00Z', { state: 'closed' }),
        ],
        loaded: 2,
      }),
    );
    const second = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctx);
    expect(second.items.map((i) => [i.externalId, i.fields['state']])).toEqual([['1', 'closed']]);
  });

  it('reports a known issue that was closed to an import, never a foreign closed one', async () => {
    const s = syncSubject();
    const ctx = ctxOf();
    s.answer(() => page({ issues: [info(1, '2026-12-17T09:00:00Z')], loaded: 1 }));
    await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctx);
    s.answer((o) =>
      page({
        issues: [
          info(1, '2026-12-17T09:05:00Z', { state: 'closed' }),
          info(2, '2026-12-17T09:06:00Z', { state: 'closed' }),
        ].filter((i) => o.state === 'all' || i.state === o.state),
        loaded: 2,
      }),
    );
    const next = await s.connector.pull(
      { boardId: BOARD, cursor: null, since: '2026-12-17T09:30:00Z' },
      ctx,
    );
    expect(next.items.map((i) => [i.externalId, i.fields['state']])).toEqual([['1', 'closed']]);
    // The next full pass still asks for the closed ones.
    const full = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctx);
    expect(full.items.map((i) => i.externalId)).toEqual(['1']);
  });

  it('reads comments only for two-way sources', async () => {
    for (const comments of [false, true]) {
      const s = subject({ repositories: [REPO], comments });
      const issue = await s.provider.createIssue(REPO, { title: 'A' });
      await s.provider.commentIssue(REPO, issue.number, 'Hallo');
      const result = await s.connector.pull({ boardId: BOARD, cursor: null, since: null }, ctxOf());
      expect(result.items[0]!.comments?.map((c) => c.body) ?? []).toEqual(
        comments ? ['Hallo'] : [],
      );
    }
  });

  it('push writes only title, text and state; labels and other fields are refused', async () => {
    const s = subject({ repositories: [REPO] });
    const issue = await s.provider.createIssue(REPO, { title: 'A' });
    const version = versionOf(s.provider.issues[0]!);
    const push = (fields: Record<string, string>, base: string | null = version) =>
      s.connector.push!(
        {
          boardId: BOARD,
          changes: [
            {
              idempotencyKey: `k-${Math.random()}`,
              op: 'update',
              externalId: String(issue.number),
              baseVersion: base,
              fields,
            },
          ],
        },
        ctxOf(),
      );
    expect((await push({ labels: 'x' }))[0]).toMatchObject({
      status: 'rejected',
      code: 'field_not_writable',
    });
    expect((await push({ state: 'weird' }))[0]).toMatchObject({
      status: 'rejected',
      code: 'invalid_value',
    });
    expect((await push({ state: 'closed', body: 'neu' }))[0]).toMatchObject({ status: 'applied' });
    expect(s.provider.issues[0]).toMatchObject({ state: 'closed', body: 'neu', title: 'A' });
    // Stale base: conflict, nothing changed.
    s.provider.issues[0]!.updated_at = '2030-01-01T00:00:00.000Z';
    expect((await push({ title: 'B' }))[0]).toMatchObject({ status: 'conflict' });
    expect(s.provider.issues[0]!.title).toBe('A');
  });

  it('verifies the GitHub signature with the secret of the link and names the board and the delivery', async () => {
    const s = subject({});
    const body = JSON.stringify({
      repository: { name: 'demo', owner: { login: 'octo' } },
      issue: { number: 1 },
    });
    const headers = {
      'X-Hub-Signature-256': signWebhook(SECRET, body),
      'X-GitHub-Event': 'issues',
      'X-GitHub-Delivery': 'd-1',
    };
    const ok = await s.connector.verifyWebhook!({ headers, body, secret: SECRET }, ctxOf());
    expect(ok).toEqual({ valid: true, deliveryId: 'd-1', boardIds: ['octo/demo'] });
    expect(
      (await s.connector.verifyWebhook!({ headers, body, secret: 'other' }, ctxOf())).valid,
    ).toBe(false);
    expect((await s.connector.verifyWebhook!({ headers, body }, ctxOf())).valid).toBe(false);
    const ping = await s.connector.verifyWebhook!(
      { headers: { ...headers, 'X-GitHub-Event': 'ping' }, body: '{}', secret: SECRET },
      ctxOf(),
    );
    expect(ping.valid).toBe(false);
  });

  it('keys stored state by connection (token hash), never by the token itself', () => {
    const config = gitIssuesConfigSchema.parse({});
    const key = repoStateKey(config, 'Octo/Demo', 'ghp_example_token_value');
    expect(key).not.toContain('ghp_');
    expect(key).toContain('octo/demo');
  });
});
