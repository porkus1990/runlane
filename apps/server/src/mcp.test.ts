/**
 * The MCP server end to end: run service, runner, the MCP configuration it writes and a stand-in
 * agent that uses it with the official MCP client over HTTP.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AsyncQueue } from '@runlane/runner-core/async-queue';
import {
  type Executor,
  type RunContext,
  type RunnerAgent,
  type RunOutcome,
} from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Approval, Card, Column, Run, RunEventData } from '@runlane/shared';
import { hashToken, randomToken } from './auth/tokens.ts';
import { mcpSettings, DEFAULT_WAIT_MS } from './mcp/server.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

interface Agent {
  ctx: RunContext;
  url: string;
  token: string;
  /** The MCP configuration the runner wrote. */
  servers: Record<string, { url?: string; headers?: Record<string, string> }>;
  /** Calls a tool like Claude Code would, with the matching events. */
  call(name: string, args?: object): Promise<{ text: string; isError: boolean }>;
  json(name: string, args?: object): Promise<Record<string, unknown>>;
  /** Like a visible run (AP 5.1): reports a status and takes input. */
  status(status: 'needs_input' | 'running'): void;
  input: Promise<string>;
}
type Script = (agent: Agent) => Promise<string | void>;

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let runner: RunnerAgent;
let columns: Column[];
let scripts: Script[];
let agents: Agent[];
let published: number;
/** What the publish step (pull request) is given. */
let handedIn: RunOutcome['result'];

function toolAgent(): Executor {
  return {
    id: 'fake',
    restrictsTools: true,
    detect: async () => ({ installed: true, version: '1', authenticated: true }),
    models: async () => [],
    async start(ctx) {
      const events = new AsyncQueue<RunEventData>();
      const config = JSON.parse(await readFile(ctx.mcpConfigPath!, 'utf8'));
      const { url, headers } = config.mcpServers.werkbank;
      const client = new Client({ name: 'test-agent', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
      );
      let calls = 0;
      let send: (text: string) => void;
      const input = new Promise<string>((done) => (send = done));
      const agent: Agent = {
        status: (status) => events.push({ type: 'status', payload: { status } }),
        input,
        ctx,
        url,
        servers: config.mcpServers,
        token: headers.Authorization.replace('Bearer ', ''),
        async call(name, args = {}) {
          const call_id = `c${++calls}`;
          const tool = `mcp__werkbank__${name}`;
          events.push({ type: 'tool_call', payload: { call_id, tool, input: args } });
          const result = await client.callTool({ name, arguments: { ...args } });
          const text = (result.content as { text: string }[]).map((c) => c.text).join('');
          const isError = result.isError === true;
          events.push({
            type: 'tool_result',
            payload: { call_id, output: text, is_error: isError },
          });
          return { text, isError };
        },
        async json(name, args) {
          const { text, isError } = await agent.call(name, args);
          expect(isError, text).toBe(false);
          return JSON.parse(text);
        },
      };
      agents.push(agent);
      const script = scripts.shift() ?? (async () => {});
      const done = (async (): Promise<RunOutcome> => {
        const summary = (await script(agent)) || 'Letzte Nachricht.';
        await client.close();
        return {
          status: 'succeeded',
          exit_reason: null,
          result: { summary },
          usage: null,
          session_ref: 'sess-1',
        };
      })().finally(() => events.end());
      done.catch(() => {});
      return {
        events,
        sendInput: async (text) => send(text),
        cancel: async () => {},
        wait: () => done,
      };
    },
  };
}

beforeEach(async () => {
  box = createSandbox();
  scripts = [];
  agents = [];
  published = 0;
  mcpSettings.waitMs = DEFAULT_WAIT_MS;
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.listen({ port: 0, host: '127.0.0.1' });
  cookies = await loginOwner(app);
  columns = (await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' })).columns;
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  runner = await startEmbeddedRunner(app, {
    executors: [toolAgent()],
    log: () => {},
    heartbeatMs: 30,
    cancelGraceMs: 500,
    afterRun: async ({ outcome }) => {
      published++;
      handedIn = outcome.result;
      return outcome;
    },
  });
});

afterEach(async () => {
  await runner.stop();
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

async function card(patch: object = {}): Promise<Card> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((c) => c.name === 'Bereit')!.id,
    title: 'Aufgabe',
    body: 'Tu was.',
    agent_config: { executor: 'fake' },
    ...patch,
  });
  return card;
}

const start = (id: string) => api('POST', `/api/cards/${id}/runs`, {});
const runsOf = (id: string) => app.ctx.repos.runs.listByCard(id);
const commentsOf = (id: string) => app.ctx.repos.cardComments.listByCard(id);
const columnOf = (id: string) =>
  columns.find((c) => c.id === app.ctx.repos.cards.get(id)!.column_id)!.name;
const until = (check: () => unknown) =>
  expect.poll(check, { timeout: 10_000, interval: 20 }).toBeTruthy();
const statusIs = (id: string, status: Run['status'], attempt = 1) =>
  until(() => runsOf(id)[attempt - 1]?.status === status);

const paused_ = (id: string, attempt: number) =>
  until(() => {
    const run = runsOf(id)[attempt - 1];
    return run?.status === 'awaiting_approval' && !app.ctx.repos.jobs.findByRun(run.id);
  });

const rpc = (token: string | null) =>
  app.inject({
    method: 'POST',
    url: '/api/mcp',
    headers: {
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });

test('a task reported as not completed fails the run and keeps the card from moving on', async () => {
  let refused: { isError: boolean } | undefined;
  scripts.push(async (agent) => {
    refused = await agent.call('report_result', { summary: 'x', completed: false });
    await agent.call('report_result', {
      summary: 'Ich habe nur nachgesehen.',
      completed: false,
      missing: 'Mir fehlt das Werkzeug zum Senden.',
    });
  });
  const c = await card();
  await start(c.id);
  await statusIs(c.id, 'failed');

  expect(refused).toMatchObject({ isError: true });
  expect(runsOf(c.id)[0]).toMatchObject({
    exit_reason: 'not_completed',
    result: { completed: false, missing: 'Mir fehlt das Werkzeug zum Senden.' },
  });
  // The publish step learns about it, so that it opens no pull request.
  expect(handedIn).toMatchObject({ completed: false });
  // The default board has no column for failures: the owner is asked.
  expect(columnOf(c.id)).toBe('Wartet auf dich');
  const bodies = commentsOf(c.id).map((x) => x.body);
  expect(bodies.at(-1)).toContain('nicht erledigt');
  expect(bodies.at(-1)).toContain('Mir fehlt das Werkzeug zum Senden.');
});

test('the publish step gets the report, not the last chat message', async () => {
  scripts.push(async (agent) => {
    await agent.call('report_result', { completed: true, summary: 'Der Bericht.' });
    return 'Den Bericht habe ich abgegeben.';
  });
  const c = await card();
  await start(c.id);
  await statusIs(c.id, 'succeeded');

  // The pull request is built from what the publish step is handed (D-336).
  expect(handedIn).toMatchObject({ summary: 'Der Bericht.' });
});

test('the tools work on the own card and project, the report becomes the result', async () => {
  await api('POST', '/api/projects', { slug: 'other', name: 'Other' });
  const foreign = await api('POST', '/api/projects/other/cards', {
    column_id: app.ctx.repos.columns.listByProject(
      app.ctx.repos.projects.findBySlug('other')!.id,
    )[0]!.id,
    title: 'Fremd',
  });
  const seen: Record<string, unknown> = {};
  scripts.push(async (agent) => {
    seen.card = await agent.json('get_card');
    seen.foreign = await agent.call('get_card', { ref: foreign.card.ref });
    seen.foreignComment = await agent.call('comment', { ref: foreign.card.id, text: 'x' });
    await agent.call('comment', { text: `Zwischenstand, Token ${agent.token}` });
    seen.follow = await agent.json('create_card', { title: 'Folge', depends_on: ['DEMO-1'] });
    seen.triggerColumn = await agent.call('create_card', { title: 'Los', column: 'Umsetzung' });
    await agent.call('report_result', {
      completed: true,
      summary: 'Alles gebaut.',
      open_points: ['Doku fehlt'],
      tests: { command: 'pnpm test', passed: true },
    });
  });
  const c = await card();
  await start(c.id);
  await statusIs(c.id, 'succeeded');

  expect(seen.card).toMatchObject({ ref: 'DEMO-1', title: 'Aufgabe', column: 'Umsetzung' });
  expect(seen.foreign).toMatchObject({ isError: true });
  expect(seen.foreignComment).toMatchObject({ isError: true });
  expect(commentsOf(foreign.card.id)).toEqual([]);
  expect(seen.triggerColumn).toMatchObject({ isError: true });
  const follow = app.ctx.repos.cards.findByNumber(c.project_id, 2)!;
  expect(follow).toMatchObject({ title: 'Folge', depends_on: [c.id] });
  expect(runsOf(follow.id)).toEqual([]);
  expect(runsOf(c.id)[0]!.result).toMatchObject({
    summary: 'Alles gebaut.',
    open_points: ['Doku fehlt'],
    tests: { command: 'pnpm test', passed: true },
  });
  const bodies = commentsOf(c.id).map((x) => x.body);
  expect(bodies.join('\n')).toContain('Alles gebaut.');
  expect(bodies.join('\n')).not.toContain(agents[0]!.token);
  expect(JSON.stringify(runService(app.ctx).events(runsOf(c.id)[0]!.id))).not.toContain(
    agents[0]!.token,
  );
  expect(columnOf(c.id)).toBe('Review');
  expect(published).toBe(1);
});

test('a card whose work moved to other cards is done only when they are', async () => {
  scripts.push(async (agent) => {
    await agent.json('create_card', { title: 'Teil 1' });
    await agent.json('create_card', { title: 'Teil 2' });
    await agent.json('create_card', { title: 'Nebenbei', part_of_task: false });
    await agent.json('create_card', { title: 'Danach', depends_on: ['DEMO-1'] });
    await agent.call('report_result', { completed: true, summary: 'Zwei Karten angelegt.' });
  });
  const c = await card({
    kind: 'action',
    agent_config: { executor: 'fake', approval_level: 'none' },
  });
  await start(c.id);
  await statusIs(c.id, 'succeeded');
  expect(columnOf(c.id)).toBe('Wartet auf dich');
  expect(commentsOf(c.id).at(-1)!.body).toContain('Folgekarten verteilt: DEMO-2, DEMO-3.');

  const detail = await api('GET', `/api/cards/${c.id}`);
  expect(detail.follow_ups.map((f: { title: string }) => f.title)).toEqual(['Teil 1', 'Teil 2']);
  const [first, second] = detail.follow_ups;
  expect((await api('GET', `/api/cards/${first.id}`)).origin).toMatchObject({ ref: 'DEMO-1' });

  const done = app.ctx.repos.columns.listByProject(c.project_id).find((x) => x.role === 'done')!;
  const finish = (id: string) => api('POST', `/api/cards/${id}/move`, { column_id: done.id });
  await finish(first.id);
  await new Promise((resolve) => setImmediate(resolve));
  expect(columnOf(c.id)).toBe('Wartet auf dich');
  await finish(second.id);
  await expect.poll(() => columnOf(c.id)).toBe('Erledigt');
});

test('plugin tools of the card come along, behind the gateway', async () => {
  const location = fileURLToPath(new URL('../../../plugins/_template', import.meta.url));
  const origin = { source: 'local-path', location };
  await api('POST', '/api/plugins', origin);
  const { plugin } = await api('POST', '/api/plugins/preview', origin);
  await api('POST', '/api/plugins/template/enable', {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
  let tools: string[] = [];
  scripts.push(async (agent) => {
    const client = new Client({ name: 'test-agent', version: '1' });
    const { url, headers } = agent.servers['werkbank-plugins']!;
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url!), { requestInit: { headers: headers! } }),
    );
    tools = (await client.listTools()).tools.map((t) => t.name);
    await client.close();
  });
  const c = await card({
    agent_config: { executor: 'fake', tools: ['template.hello', 'gone.tool'] },
  });
  await start(c.id);
  await statusIs(c.id, 'succeeded');
  expect(Object.keys(agents[0]!.servers).sort()).toEqual(['werkbank', 'werkbank-plugins']);
  expect(tools).toEqual(['template_hello', 'freigabe_ausfuehren']);
  expect(JSON.stringify(runService(app.ctx).events(runsOf(c.id)[0]!.id))).toContain('Plugin gone');
});

test('the token is only good for its running run', async () => {
  let release: () => void;
  scripts.push(() => new Promise<void>((done) => (release = done)));
  const c = await card();
  await start(c.id);
  await until(() => agents.length === 1);
  const { token, url } = agents[0]!;
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/mcp$/);

  expect((await rpc(token)).statusCode).toBe(200);
  expect((await rpc(null)).statusCode).toBe(401);
  expect((await rpc(`${token}x`)).statusCode).toBe(401);
  // Worth nothing for the rest of the API.
  const other = await app.inject({
    url: '/api/cards',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(other.statusCode).toBe(401);
  // Expired.
  const job = app.ctx.repos.jobs.findByRun(runsOf(c.id)[0]!.id)!;
  app.ctx.repos.jobs.update(job.id, {
    payload: { ...job.payload, token_expires_at: '2000-01-01T00:00:00.000Z' },
  });
  expect((await rpc(token)).statusCode).toBe(401);
  app.ctx.repos.jobs.update(job.id, { payload: job.payload });

  release!();
  await statusIs(c.id, 'succeeded');
  expect((await rpc(token)).statusCode).toBe(401);
});

describe('questions', () => {
  test('structured choices stay bound to the current question and preserve edited free text', async () => {
    const choices = {
      options: [
        { id: 'one', label: 'Einzeln', answer: 'Eine Datei', consequence: 'Kleiner Download' },
      ],
      recommended_option_id: 'one',
      rationale: 'Nur eine Änderung.',
    };
    scripts.push(async (agent) => {
      await agent.call('ask_user', { question: 'Wie exportieren?', choices });
    });
    scripts.push(
      async (agent) => void (await agent.call('report_result', { completed: true, summary: 'OK' })),
    );
    const c = await card();
    await start(c.id);
    await statusIs(c.id, 'needs_input');
    const run = runsOf(c.id)[0]!;
    const detail = await api('GET', '/api/cards/' + c.id);
    const question_id = commentsOf(c.id)[0]!.id;
    expect(detail.events).toContainEqual(
      expect.objectContaining({ type: 'question_options', payload: { question_id, choices } }),
    );
    const url = '/api/runs/' + run.id + '/input';
    const send = (question: string, option_id: string) =>
      app.inject({
        method: 'POST',
        url,
        cookies,
        payload: { text: 'Eine Datei als CSV', question_id: question, option_id },
      });
    expect((await send(c.id, 'one')).statusCode).toBe(409);
    expect((await send(question_id, 'unknown')).statusCode).toBe(409);
    const answers = await Promise.all([send(question_id, 'one'), send(question_id, 'one')]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    await statusIs(c.id, 'succeeded', 2);
    expect(runsOf(c.id)[1]!.prompt).toContain('Eine Datei als CSV');
    expect(commentsOf(c.id).filter((c) => c.kind === 'answer')).toHaveLength(1);
  });

  test('ask_user, answer, the next run continues the session', async () => {
    let after: { text: string; isError: boolean };
    scripts.push(async (agent) => {
      await agent.call('ask_user', { question: 'Welche Farbe?' });
      after = await agent.call('report_result', { completed: true, summary: 'zu früh' });
    });
    scripts.push(
      async (agent) =>
        void (await agent.call('report_result', { completed: true, summary: 'Blau.' })),
    );
    // One run per day is enough: answering is not a new attempt.
    await app.inject({
      method: 'PATCH',
      url: '/api/automation',
      cookies,
      payload: { max_runs_per_card_per_day: 1 },
    });
    const c = await card();
    await start(c.id);
    await statusIs(c.id, 'needs_input');
    await until(
      () => runner.activeRuns === 0 && !app.ctx.repos.jobs.findByRun(runsOf(c.id)[0]!.id),
    );
    expect(after!.isError).toBe(true);
    expect(published).toBe(0);
    expect(columnOf(c.id)).toBe('Wartet auf dich');
    expect(commentsOf(c.id)).toMatchObject([{ kind: 'question', body: 'Welche Farbe?' }]);

    // Waiting needs no agent: neither a sweep nor a reconnect loses it.
    const service = runService(app.ctx);
    service.sweep(Date.now() + 3_600_000);
    await service.runnerLost(runsOf(c.id)[0]!.runner_id!);
    expect(runsOf(c.id)[0]!.status).toBe('needs_input');

    await api('POST', `/api/runs/${runsOf(c.id)[0]!.id}/input`, { text: 'Blau' });
    await statusIs(c.id, 'succeeded', 2);
    const [first, second] = runsOf(c.id);
    expect(first).toMatchObject({ status: 'succeeded', exit_reason: 'answered' });
    expect(second).toMatchObject({ parent_run_id: first!.id, branch: first!.branch });
    expect(second!.prompt).toContain('Antwort: Blau');
    expect(agents[1]!.ctx.resumeSessionRef).toBe('sess-1');
    expect(commentsOf(c.id).map((x) => x.kind)).toEqual(['question', 'answer', 'summary']);
    expect(columnOf(c.id)).toBe('Review');
    expect(published).toBe(1);
  });

  test.each(['after', 'before'])(
    'a visible run takes an answer given %s it waits as input',
    async (when) => {
      let answered: () => void;
      const given = new Promise<void>((done) => (answered = done));
      let typed = '';
      scripts.push(async (agent) => {
        await agent.call('ask_user', { question: 'A oder B?' });
        if (when === 'before') await given;
        agent.status('needs_input');
        typed = await agent.input;
        agent.status('running');
        await agent.call('report_result', { completed: true, summary: `Gewählt: ${typed}` });
      });
      const c = await card();
      await start(c.id);
      await statusIs(c.id, 'needs_input');
      const run = runsOf(c.id)[0]!;
      const waiting = () =>
        runService(app.ctx)
          .events(run.id)
          .filter((e) => e.type === 'status' && e.payload.status === 'needs_input').length === 2;
      if (when === 'after') await until(waiting);
      await api('POST', `/api/runs/${run.id}/input`, { text: 'B' });
      answered!();
      await statusIs(c.id, 'succeeded');
      expect(typed).toBe('B');
      expect(runsOf(c.id)).toHaveLength(1);
      expect(runsOf(c.id)[0]!.result?.summary).toBe('Gewählt: B');
      expect(published).toBe(1);
    },
  );

  test('an answer that arrives before the agent has ended is kept', async () => {
    let release: () => void;
    scripts.push(async (agent) => {
      await agent.call('ask_user', { question: 'A oder B?' });
      await new Promise<void>((done) => (release = done));
    });
    const c = await card();
    await start(c.id);
    await statusIs(c.id, 'needs_input');
    const run = runsOf(c.id)[0]!;
    await api('POST', `/api/runs/${run.id}/input`, { text: 'B' });
    const twice = await app.inject({
      method: 'POST',
      url: `/api/runs/${run.id}/input`,
      cookies,
      payload: { text: 'A' },
    });
    expect(twice.statusCode).toBe(409);
    release!();
    await statusIs(c.id, 'succeeded', 2);
    expect(runsOf(c.id)[1]!.prompt).toContain('Antwort: B');
  });
});

describe('approvals', () => {
  const latest = (cardId: string) =>
    app.ctx.repos.approvals
      .list()
      .filter((a) => a.card_id === cardId)
      .sort((a, b) => a.id.localeCompare(b.id))
      .at(-1)!;
  const decide = async (approval: Approval, body: object) => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/decision`,
      cookies,
      payload: { hash: approval.request.hash, ...body },
    });
    return { status: response.statusCode, body: response.json() };
  };
  const paused = (cardId: string) =>
    until(
      () =>
        runsOf(cardId)[0]?.status === 'awaiting_approval' &&
        !app.ctx.repos.jobs.findByRun(runsOf(cardId)[0]!.id),
    );
  const gate = (agent: Agent, path: string, body: object) =>
    fetch(`${agent.url}/gateway/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${agent.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json() as Promise<Record<string, unknown>>);
  const mail = {
    plugin_id: 'gmail',
    tool: 'gmail.send',
    effect: 'external',
    preview: 'email',
    input: { to: 'max@example.org', subject: 'Donnerstag', body: 'Bis dann.' },
  };

  test('the run pauses without runner or time limit, the decision continues it', async () => {
    scripts.push(async (agent) => {
      const answer = await agent.json('request_approval', { title: 'Plan', text: '1. bauen' });
      expect(answer).toMatchObject({ status: 'pending' });
    });
    const c = await card();
    await start(c.id);
    await paused(c.id);
    expect(columnOf(c.id)).toBe('Wartet auf dich');
    expect(commentsOf(c.id)).toMatchObject([{ kind: 'plan' }]);
    expect(published).toBe(0);
    await until(() => runner.activeRuns === 0);
    // Waiting is not running time: the sweep leaves it alone however long it takes.
    runService(app.ctx).sweep(Date.now() + 10 * 3_600_000);
    expect(runsOf(c.id)[0]!.status).toBe('awaiting_approval');

    const approval = latest(c.id);
    expect((await decide(approval, { decision: 'approved', hash: 'other' })).status).toBe(409);
    expect((await decide(approval, { decision: 'approved', note: 'ok' })).status).toBe(200);
    expect((await decide(approval, { decision: 'approved' })).status).toBe(409);
    await statusIs(c.id, 'succeeded', 2);
    const [first, second] = runsOf(c.id);
    expect(first).toMatchObject({ status: 'succeeded', exit_reason: 'decided' });
    expect(second).toMatchObject({ parent_run_id: first!.id, session_ref: 'sess-1' });
    expect(second!.prompt).toContain('Freigegeben: Plan');
  });

  test('only a logged-in human decides, never a token', async () => {
    scripts.push(async (agent) => void (await agent.call('request_approval', { title: 'x' })));
    const c = await card();
    await start(c.id);
    await paused(c.id);
    const approval = latest(c.id);
    const response = await app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/decision`,
      headers: { authorization: `Bearer ${agents[0]!.token}` },
      payload: { decision: 'approved', hash: approval.request.hash },
    });
    expect(response.statusCode).toBe(401);
  });

  test('an approved call runs exactly once, only as shown or as changed', async () => {
    const seen: Record<string, unknown>[] = [];
    scripts.push(async (agent) => {
      seen.push(await gate(agent, 'request', mail));
      seen.push(await gate(agent, 'request', mail));
    });
    const c = await card();
    await start(c.id);
    await paused(c.id);
    expect(seen.map((a) => a.decision)).toEqual(['pending', 'pending']);
    expect(seen[0]!.approval_id).toBe(seen[1]!.approval_id);
    const approval = latest(c.id);
    expect(approval).toMatchObject({ kind: 'send', request: { input: mail.input } });

    const changed = { ...mail.input, subject: 'Freitag' };
    scripts.push(async (agent) => {
      seen.push(await gate(agent, 'take', { approval_id: approval.id }));
      seen.push(await gate(agent, 'take', { approval_id: approval.id }));
      // Used up: the same call asks again.
      seen.push(await gate(agent, 'request', { ...mail, input: changed }));
    });
    expect((await decide(approval, { decision: 'approved', input: changed })).status).toBe(200);
    await paused_(c.id, 2);
    expect(seen[2]).toMatchObject({ decision: 'approved', tool: 'gmail.send', input: changed });
    expect(seen[3]).toMatchObject({ decision: 'rejected' });
    expect(seen[4]).toMatchObject({ decision: 'pending' });
    expect(runsOf(c.id)[1]!.prompt).toContain('freigabe_ausfuehren');
  });

  test('a call that differs from the approved one asks anew', async () => {
    scripts.push(async (agent) => void (await gate(agent, 'request', mail)));
    const c = await card();
    await start(c.id);
    await paused(c.id);
    let answer: Record<string, unknown> = {};
    scripts.push(async (agent) => {
      const input = { ...mail.input, to: 'other@example.org' };
      answer = await gate(agent, 'request', { ...mail, input });
    });
    await decide(latest(c.id), { decision: 'approved' });
    await paused_(c.id, 2);
    expect(answer).toMatchObject({ decision: 'pending' });
  });

  test('rejected without a note ends the run; with one the agent hears it', async () => {
    scripts.push(async (agent) => void (await gate(agent, 'request', mail)));
    const c = await card();
    await start(c.id);
    await paused(c.id);
    await decide(latest(c.id), { decision: 'rejected' });
    expect(runsOf(c.id)).toMatchObject([{ status: 'cancelled', exit_reason: 'rejected' }]);

    let again: Record<string, unknown> = {};
    scripts.push(async (agent) => void (await gate(agent, 'request', mail)));
    scripts.push(async (agent) => void (again = await gate(agent, 'request', mail)));
    const d = await card();
    await start(d.id);
    await paused(d.id);
    await decide(latest(d.id), { decision: 'rejected', note: 'Freundlicher.' });
    await statusIs(d.id, 'succeeded', 2);
    expect(again).toMatchObject({ decision: 'rejected', note: 'Freundlicher.' });
    expect(runsOf(d.id)[1]!.prompt).toContain('Freundlicher.');
  });

  test('hard locks hold at level none, unknown calls and secrets are not offered', async () => {
    const seen: Record<string, unknown>[] = [];
    scripts.push(async (agent) => {
      const call = (tool: string, input: object) =>
        gate(agent, 'request', { plugin_id: 'github', tool, effect: 'external', input });
      seen.push(await call('github.merge_pull_request', { number: 1 }));
      seen.push(await call('github.delete_repository', { name: 'x' }));
      seen.push(await call('github.push_files', { branch: 'main' }));
      seen.push(await call('github.create_issue', { body: agent.token }));
    });
    const c = await card({ agent_config: { executor: 'fake', approval_level: 'none' } });
    await start(c.id);
    await statusIs(c.id, 'succeeded');
    expect(seen.map((a) => a.decision)).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);
    expect(app.ctx.repos.approvals.list()).toEqual([]);
  });

  test('level plan: a run that did not ask hands in its answer as the plan', async () => {
    const seen: Record<string, unknown>[] = [];
    scripts.push(async (agent) => {
      expect(agent.ctx.restrict).toBe('plan');
      seen.push(await gate(agent, 'request', mail));
      return 'Erst lesen, dann senden.';
    });
    const c = await card({ agent_config: { executor: 'fake', approval_level: 'plan' } });
    await start(c.id);
    await paused(c.id);
    expect(seen[0]).toMatchObject({ decision: 'rejected' });
    expect(published).toBe(0);
    expect(latest(c.id)).toMatchObject({
      kind: 'plan',
      request: { text: 'Erst lesen, dann senden.' },
    });

    scripts.push(async (agent) => {
      expect(agent.ctx.restrict).toBeUndefined();
      // Internal steps are free once the plan stands, external ones are not.
      seen.push(await gate(agent, 'request', { ...mail, effect: 'internal' }));
      seen.push(await gate(agent, 'request', { ...mail, input: { to: 'b@example.org' } }));
    });
    await decide(latest(c.id), { decision: 'approved' });
    await paused_(c.id, 2);
    expect(seen.slice(1).map((a) => a.decision)).toEqual(['approved', 'pending']);
  });

  test('after 24 hours the request expires, the run is paused and can be continued', async () => {
    scripts.push(async (agent) => void (await gate(agent, 'request', mail)));
    const c = await card();
    await start(c.id);
    await paused(c.id);
    const approval = latest(c.id);
    app.ctx.repos.approvals.update(approval.id, { expires_at: '2000-01-01T00:00:00.000Z' });
    expect((await decide(approval, { decision: 'approved' })).body.error.code).toBe(
      'approvals.expired',
    );
    expect(runsOf(c.id)[0]!.status).toBe('awaiting_approval');
    const { approvals } = await api('GET', '/api/approvals?open=1');
    expect(approvals).toMatchObject([{ id: approval.id, status: 'expired', paused: true }]);

    let again: Record<string, unknown> = {};
    scripts.push(async (agent) => void (again = await gate(agent, 'request', mail)));
    await api('POST', `/api/approvals/${approval.id}/resume`, {});
    await paused_(c.id, 2);
    expect(again).toMatchObject({ decision: 'pending' });
    expect(again.approval_id).not.toBe(approval.id);
  });

  test('a cancelled run expires its pending approval', async () => {
    scripts.push(async (agent) => void (await agent.call('request_approval', { title: 'x' })));
    const c = await card();
    await start(c.id);
    await paused(c.id);
    await api('POST', `/api/runs/${runsOf(c.id)[0]!.id}/cancel`, {});
    expect(app.ctx.repos.approvals.listPending()).toEqual([]);
  });

  test('an executor that cannot be restricted gets no run that needs it', async () => {
    const c = await card({ agent_config: { executor: 'other', approval_level: 'every_step' } });
    runner.stop();
    runner = await startEmbeddedRunner(app, {
      executors: [{ ...toolAgent(), id: 'other' }],
      log: () => {},
    });
    await start(c.id);
    await statusIs(c.id, 'failed');
    expect(runsOf(c.id)[0]!.exit_reason).toBe('approval_level_unsupported');
  });
});

test('resources are shared per runner and freed with the run', async () => {
  mcpSettings.waitMs = 300;
  await runner.stop();
  runner = await startEmbeddedRunner(app, {
    executors: [toolAgent()],
    log: () => {},
    limits: { max_parallel: 2, resources: { build: 1 } },
  });
  const results: unknown[] = [];
  let release: () => void;
  const released = new Promise<void>((done) => (release = done));
  scripts.push(async (agent) => {
    results.push(await agent.json('acquire', { resource: 'build' }));
    results.push(await agent.json('acquire', { resource: 'build' }));
    await released;
  });
  scripts.push(async (agent) => {
    results.push(await agent.json('acquire', { resource: 'build' }));
    release!();
    mcpSettings.waitMs = 5_000;
    results.push(await agent.json('acquire', { resource: 'build' }));
    results.push(await agent.json('release', { resource: 'build' }));
  });
  await api('POST', '/api/projects', { slug: 'two', name: 'Two' });
  const first = await card();
  await start(first.id);
  await until(() => results.length === 2);
  const two = app.ctx.repos.projects.findBySlug('two')!;
  const { card: second } = await api('POST', '/api/projects/two/cards', {
    column_id: app.ctx.repos.columns.listByProject(two.id)[0]!.id,
    title: 'Zwei',
    body: 'x',
    kind: 'research',
    agent_config: { executor: 'fake' },
  });
  await start(second.id);
  await statusIs(second.id, 'succeeded');
  expect(results.map((r) => (r as { status: string }).status)).toEqual([
    'acquired',
    'held',
    'busy',
    'acquired',
    'released',
  ]);
});

test('Codex keeps local login unless API billing is explicitly enabled', async () => {
  const { connection } = await api('POST', '/api/connections', {
    type: 'openai',
    name: 'OpenAI',
    secret: 'fake-openai-value',
  });
  const service = runService(app.ctx);
  await runner.stop();
  const host = app.ctx.repos.runners.create({
    name: 'codex-host',
    kind: 'embedded',
    token_id: null,
    capabilities: { executors: ['codex-cli', 'claude-code'], os: 'linux', tools: [], labels: [] },
    limits: { max_parallel: 1, resources: {} },
  });
  const claim = async (executor: string) => {
    const c = await card({ agent_config: { executor } });
    service.enqueue(c.id, { actor: 'system' });
    const assignment = (await service.claim(host))!;
    service.cancel(assignment.run.id, 'system');
    return assignment.secrets;
  };
  expect(await claim('codex-cli')).toEqual({});
  app.ctx.repos.connections.update(connection.id, { config: { use_for_runs: 'all' } });
  expect(await claim('codex-cli')).toEqual({ CODEX_API_KEY: 'fake-openai-value' });
  expect(await claim('claude-code')).toEqual({});
});

test('the API key of the anthropic connection goes to the embedded runner only', async () => {
  const { connection } = await api('POST', '/api/connections', {
    type: 'anthropic',
    name: 'API',
    secret: 'sk-ant-api03-test-key-0123456789',
  });
  const service = runService(app.ctx);
  await runner.stop();
  const host = (kind: 'embedded' | 'remote', project_id: string) => {
    const { runners, apiTokens } = app.ctx.repos;
    const token =
      kind === 'remote'
        ? apiTokens.create({
            name: 'Test Linux',
            project_id,
            hash: hashToken(randomToken()),
            scopes: ['runner'],
            expires_at: null,
          })
        : null;
    return runners.create({
      name: `host-${kind}`,
      kind,
      token_id: token?.id ?? null,
      capabilities: { executors: ['claude-code'], os: 'linux', tools: [], labels: [] },
      limits: { max_parallel: 1, resources: {} },
    });
  };
  const claim = async (kind: 'embedded' | 'remote') => {
    const c = await card({ agent_config: { executor: 'claude-code' } });
    service.enqueue(c.id, { actor: 'system' });
    const assignment = (await service.claim(host(kind, c.project_id)))!;
    service.cancel(assignment.run.id, 'system');
    app.ctx.repos.runners.delete(assignment.run.runner_id!);
    return assignment;
  };
  expect((await claim('remote')).secrets).toEqual({});
  const own = await claim('embedded');
  expect(own.secrets).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-api03-test-key-0123456789' });
  expect(own.mcp_config).toMatchObject({
    mcpServers: { werkbank: { type: 'http', url: '/api/mcp' } },
  });
  app.ctx.repos.connections.update(connection.id, { config: { use_for_runs: 'all' } });
  expect((await claim('remote')).secrets).toHaveProperty('ANTHROPIC_API_KEY');
  app.ctx.repos.connections.update(connection.id, { config: { use_for_runs: 'none' } });
  expect((await claim('embedded')).secrets).toEqual({});
});

test('the publish step gets the agent’s report, without secrets (AP 6.7)', async () => {
  const leaked = `ghp_${'a1'.repeat(18)}`;
  scripts.push(async (agent) => {
    await agent.call('report_result', {
      completed: true,
      summary: `Bericht ${leaked}`,
      open_points: ['Rest'],
    });
  });
  const c = await card();
  await start(c.id);
  await statusIs(c.id, 'succeeded');
  expect(handedIn).toMatchObject({ summary: 'Bericht [redacted]', open_points: ['Rest'] });
});
