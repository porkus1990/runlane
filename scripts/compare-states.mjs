/**
 * Compare the compiled workspace's states with the offline reference catalogue.
 * Run after the web build and reference-states.mjs. Example data stays inside this test.
 */
/* global document, projects, tasks, render, run, Image, window */
import { buildRegistry } from './state-registry.mjs';
import { chromium } from '@playwright/test';
import { inspectLayout } from './live-layout.mjs';
import fs from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const reference = process.argv[2] ?? 'docs/reference/Runlane.html';
assert(reference, 'Pass the approved Runlane.html as the first argument.');
const dir = resolve(process.argv[3] ?? 'test-results/visual');
// Practice runs the shipped local workspace from a clean document for each case.
// Live mode continues to exercise account forms and the API contract with local fixtures.
const practice = process.argv.includes('--practice');
const base = practice ? '/practice' : '';
const appBuild = resolve(process.env.VISUAL_DIST ?? 'apps/web/dist');
fs.mkdirSync(dir, { recursive: true });
const browserPath = process.env.CHROMIUM_PATH;
// Redraw complete frames on both sides. Partial rasterization can change the
// rounding of SVG edges when the app replaces a loading indicator with content.
const args = [
  '--disable-gpu-rasterization',
  '--disable-gpu',
  '--disable-partial-raster',
  '--run-all-compositor-stages-before-draw',
];
const difference = `
import json
import sys
from PIL import Image, ImageChops

with Image.open(sys.argv[1]) as actual, Image.open(sys.argv[2]) as expected:
    if actual.size != expected.size:
        raise ValueError(f"Different bitmap sizes: {actual.size} and {expected.size}")
    channels = ImageChops.difference(actual.convert("RGBA"), expected.convert("RGBA")).split()
    mask = Image.new("L", actual.size)
    for channel in channels:
        mask = ImageChops.lighter(mask, channel)
    mask = mask.point([0] + [255] * 255)
    output = Image.new("RGBA", actual.size, (230, 57, 20, 0))
    output.putalpha(mask)
    output.save(sys.argv[3])
    print(json.dumps({"different": mask.histogram()[255], "total": actual.width * actual.height}))
`;
const b = await chromium.launch({ executablePath: browserPath, args });
try {
  const ctx = await b.newContext({
    deviceScaleFactor: 1.5,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    serviceWorkers: 'block',
  });
  await ctx.route('**/*', (route) => route.abort());
  const page = await ctx.newPage(),
    ref = await ctx.newPage(),
    stats = await ctx.newPage();
  const report = [];
  const errors = [];

  const now = new Date('2026-12-16T08:18:00.000Z');
  await page.clock.setFixedTime(now);
  await ref.route('http://reference.test/', (r) =>
    r.fulfill({ contentType: 'text/html', path: resolve(reference) }),
  );
  await ref.clock.setFixedTime(now);
  await ref.goto('http://reference.test/');
  await ref.evaluate(() => document.fonts.ready);
  await ref.addStyleTag({ content: '* {transition:none!important}' });
  const { tasks: examples, projects: spaces } = await ref.evaluate(() => ({
    tasks: tasks(),
    projects: projects.map(([name], i) => ({
      id: String(i),
      slug: name.toLowerCase(),
      name,
      defaults: {},
    })),
  }));
  const initialCards = examples.map((t) => ({
    title: t.title,
    id: t.id,
    ref: t.id,
    project_id: String(t.p),
    role: t.key === 'review' ? 'review' : t.type === 'Abgenommen' ? 'done' : 'backlog',
    blocked: t.key === 'fix',
    missingBody: t.key === 'fix',
    missingRepo: t.key === 'fix',
    missingRunner: t.key === 'fix',
    status: t.key === 'question' ? 'needs_input' : t.type === 'Läuft' ? 'running' : null,
    accepted: t.type === 'Abgenommen',
    hint: t.detail,
    body: t.key === 'fix' ? '' : t.detail,
    agent_config: t.key === 'fix' ? {} : { runner_selector: { runner_id: 'runner' } },
    priority: 'mittel',
    kind: 'code',
    created_at: '2026-12-16T08:02:00Z',
    acceptance:
      t.key === 'fix'
        ? 'Zeige bei einer leeren Suche einen Hinweis und einen Link zum Zurücksetzen der Filter.'
        : '',
  }));
  const reviewUrl = 'https://github.com/radatlas.app/touren/pull/42';
  const reviewSha = '7a2bd01ab'.padEnd(40, '0');
  const reviewResult = {
    revision: reviewSha,
    pr_url: reviewUrl,
    summary: 'Achse und Tooltip zeigen die Höhe jetzt in Metern an.',
    tests: {
      passed: true,
      output: '12 von 12 Tests bestanden\nEinheit an der Achse sichtbar\nTooltip zeigt Meter an',
    },
    open_points: ['Mobile Ansicht ungeprüft'],
  };
  const makeRepo = (name) => ({
    id: 'repository-' + name,
    name,
    owner: name,
    provider: 'github',
    default_branch: 'main',
    primary: true,
  });
  const makeConnection = (type, name, scopes = []) => ({
    id: 'connection-' + type,
    name,
    type,
    status: 'ok',
    scopes,
    config: {},
    secret_hint: '••••fixture',
    last_checked_at: now.toISOString(),
  });
  const questionCard = examples.find((task) => task.key === 'question');
  const reviewCard = examples.find((task) => task.key === 'review');
  const prepareCard = examples.find((task) => task.key === 'fix');
  const googlePlugins = ['gmail', 'google-calendar'].map((id) =>
    JSON.parse(fs.readFileSync(resolve('plugins', id, 'werkbank.plugin.json'), 'utf8')),
  );
  const googleScopes = [
    ...new Set(
      googlePlugins.flatMap(({ connections }) => connections.flatMap(({ scopes }) => scopes)),
    ),
  ];

  const reset = (view) => {
    const cards = structuredClone(initialCards);
    const runs = cards
      .filter((card) => card.status === 'running')
      .map((card, i) => ({
        card,
        card_id: card.id,
        id: card.ref,
        executor: i ? 'claude-code' : 'codex-cli',
        status: 'running',
        created_at: new Date(+now - 3600000 * (i + 1)).toISOString(),
        started_at: new Date(+now - 1000 * (i ? 381 : 768)).toISOString(),
        activity: i ? 'editing' : 'tests',
        result: { summary: card.hint },
      }));
    runs.push(
      {
        id: 'question',
        card_id: questionCard.id,
        card: questionCard,
        status: 'needs_input',
        executor: 'claude-code',
      },
      {
        id: 'review',
        card_id: reviewCard.id,
        card: reviewCard,
        status: 'succeeded',
        executor: 'claude-code',
        result: reviewResult,
      },
    );
    return {
      cards,
      runs,
      repos: new Map(
        spaces.map((p) => [
          p.id,
          p.slug === 'fahrplan' && !['job0', 'd2'].includes(view)
            ? []
            : [makeRepo(p.slug + '-web')],
        ]),
      ),
      connections: [
        makeConnection('google', 'Google', googleScopes),
        makeConnection('github', 'GitHub'),
      ],
      comments: {
        [questionCard.id]: [
          { id: 'question', kind: 'question', body: 'Soll Google als Login-Option bleiben?' },
        ],
      },
      disabledPlugins: new Set(),
      automation: {
        paused: false,
        spent_today_usd: 4.28,
        daily_budget_usd: 15,
        max_parallel: 4,
        max_runs_per_card_per_day: 10,
        budget_warning: false,
        budget_exhausted: false,
      },
      mutations: [],
    };
  };
  let fixture = reset();
  let shot, beforeShot, previewSize;
  const get = (p, query) => {
    const { cards, repos, runs, connections, comments, automation } = fixture;
    if (p === 'auth/me') {
      return {
        user: {
          id: 'owner',
          name: 'Alex Keller',
          email: 'alex.keller@example.test',
          role: 'owner',
        },
      };
    }
    if (p === 'auth/sessions') return { sessions: [] };
    if (p === 'audit-log') return { entries: [] };
    if (p === 'team') return { members: [], oidc: false, required: false };
    if (p === 'automation/webhooks') return { endpoints: [] };
    if (p === 'github-apps') return { installations: [] };
    if (p === 'flows/pending' || p === 'flows/reviews') return [];
    if (p === 'google')
      return { scopes: googleScopes, redirect_uri: 'http://runlane.test/api/google/callback' };
    if (p === 'api-tokens') return { tokens: [] };
    if (p === 'models') return { rules: [], executors: {} };
    if (p === 'schedule') return { timezone: 'Europe/Berlin', catch_up: false };
    if (p === 'cloud')
      return { workflow: '', workflow_path: '.github/workflows/runlane.yml', enabled: false };
    if (p === 'notifications')
      return {
        events: { waiting: false, done: false, failed: false },
        ntfy: { enabled: false, url: '', topic: '' },
        email: {
          enabled: false,
          host: '',
          port: 587,
          security: 'starttls',
          user: '',
          from: '',
          to: '',
        },
        has_ntfy_token: false,
        has_email_password: false,
        public_url: 'http://runlane.test',
        push: { devices: [] },
      };
    if (p === 'projects') return { projects: spaces };
    if (p === 'workspace') return { cards };
    if (p === 'cards') {
      const term = query.get('q')?.toLowerCase() ?? '';
      return { cards: cards.filter((c) => (c.title + ' ' + c.ref).toLowerCase().includes(term)) };
    }
    if (p === 'approvals') return { approvals: [] };
    if (p === 'runs') {
      const projectId = query.get('project_id');
      return {
        runs: projectId
          ? runs.filter((run) =>
              cards.some((card) => card.id === run.card_id && card.project_id === projectId),
            )
          : runs
              .filter((run) => ['queued', 'running', 'preparing', 'claimed'].includes(run.status))
              .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '')),
      };
    }
    if (p === 'automation') return automation;
    if (p === 'connections/codex-login') return { status: 'apiKey' };
    if (p === 'connections/claude-login') return { status: 'connected' };
    if (p === 'runners')
      return {
        runners: [
          {
            id: 'runner',
            kind: 'embedded',
            status: 'online',
            name: 'studio-linux',
            capabilities: { executors: ['claude-code', 'codex-cli'], tools: [], labels: [] },
            limits: { max_parallel: 4 },
          },
        ],
      };
    if (p === 'connections') return { connections };
    if (p === 'import/repos' && query.get('connection_id') === 'connection-github') {
      return {
        repos: [
          {
            repo: {
              ...makeRepo('fahrplan-web'),
              owner: 'fahrplan',
              key: 'github:fahrplan/fahrplan-web',
              connection_id: 'connection-github',
            },
            archived: false,
            imported: null,
          },
        ],
      };
    }
    if (p === 'plugins')
      return {
        plugins: googlePlugins.map((manifest) => ({
          plugin_id: manifest.id,
          source: 'builtin',
          location: null,
          installed: true,
          enabled: !fixture.disabledPlugins.has(manifest.id),
          problem: null,
          description: {
            plugin_id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            tools: Object.entries(manifest.tools).map(([id, tool]) => ({ id, ...tool })),
            permissions: [],
            connections: manifest.connections,
            card_kinds: [],
            server: null,
            ui: [],
          },
        })),
      };
    if (p.startsWith('projects/')) {
      const project = spaces.find((x) => [x.id, x.slug].includes(p.split('/')[1]));
      if (project)
        return {
          project,
          cards: cards.filter((card) => card.project_id === project.id),
          columns: [{ id: 'backlog', role: 'backlog' }],
          repos: repos.get(project.id),
        };
    }
    if (p.endsWith('/review'))
      return {
        url: reviewUrl,
        base: 'main',
        sha: reviewSha,
        previewPath: 'radatlas.app/touren/bergsee',
        previewSize,
        screenshots: { after: shot, before: beforeShot },
        checks: 'success',
        files: [
          {
            filename: 'src/Height.tsx',
            additions: 1,
            deletions: 1,
            patch: "- return value;\n+ return value + ' m';",
          },
          {
            filename: 'src/Tooltip.tsx',
            additions: 1,
            deletions: 1,
            patch: "- format(height)\n+ format(height) + ' m'",
          },
          {
            filename: 'tests/profile.spec.ts',
            additions: 1,
            deletions: 0,
            patch: "+ expect(label).toBe('960 m')",
          },
        ],
      };
    if (p.startsWith('cards/')) {
      const card = cards.find((c) => c.ref === p.split('/')[1]);
      if (card && p.endsWith('/runs')) {
        const eligible = ['runner'];
        return {
          runs: runs.filter((r) => r.card_id === card.id),
          waiting_for: [],
          capacity: {
            eligible,
            status: eligible.length ? 'online' : 'offline',
            executor: card.ref.startsWith('FAH-') ? 'codex-cli' : 'claude-code',
          },
        };
      }
      if (card)
        return {
          card: {
            ...card,
            pr: card.ref === reviewCard.id ? { url: reviewUrl, number: 42, state: 'open' } : null,
          },
          comments: comments[card.id] ?? [],
          events:
            card.id === 'STU-18'
              ? [
                  {
                    type: 'question_options',
                    payload: {
                      question_id: 'question',
                      choices: {
                        options: [
                          {
                            id: 'keep',
                            label: 'Ja, beibehalten',
                            answer: 'Ja, bitte Google als Option beibehalten.',
                          },
                          {
                            id: 'mail',
                            label: 'Nur E-Mail',
                            answer: 'Nein, nur die Anmeldung per E-Mail.',
                          },
                        ],
                      },
                    },
                  },
                ]
              : card.id === prepareCard.id
                ? [{ type: 'start_blocked', created_at: '2026-12-16T08:10:00Z' }]
                : [],
        };
    }
    return {};
  };
  const mutate = (method, path, body) => {
    const { cards, repos, runs, connections, comments, automation, mutations } = fixture;
    const [, id, resource, action] = path.split('/');
    const card = cards.find((c) => c.id === id);
    const project = spaces.find((project) => [project.id, project.slug].includes(id));
    const run = runs.find((r) => r.id === id);
    const connection = connections.find((c) => c.id === id);
    const accept = (data) => {
      mutations.push({ method, path });
      return data;
    };
    const enqueue = (card, executor) => {
      const run = {
        id: 'run-' + card.id,
        card_id: card.id,
        card,
        executor,
        status: 'queued',
        created_at: now.toISOString(),
      };
      runs.push(run);
      Object.assign(card, { role: 'running', status: run.status, blocked: false });
      return run;
    };
    const dispatch = (card, run, status) => {
      run.status = status;
      run.started_at = new Date(+now - 1000).toISOString();
      card.status = status;
    };
    if (method === 'PATCH' && path === 'automation' && typeof body.paused === 'boolean') {
      Object.assign(automation, body);
      return accept(automation);
    }
    if (
      method === 'POST' &&
      path.startsWith('plugins/') &&
      resource === 'disable' &&
      googlePlugins.some((plugin) => plugin.id === id)
    ) {
      fixture.disabledPlugins.add(id);
      return accept({ plugin: { plugin_id: id, enabled: false } });
    }
    if (path.startsWith('projects/') && project && method === 'POST') {
      if (resource === 'cards' && body.title && body.column_id === 'backlog') {
        const ref = project.slug.slice(0, 3).toUpperCase() + '-125';
        const draft = { ...cardDefaults(), ...body, id: ref, ref, project_id: project.id };
        cards.unshift(draft);
        return accept({ card: draft });
      }
      if (resource === 'repos' && body.name && body.owner && body.provider === 'github') {
        const repo = { ...makeRepo(body.name), ...body };
        repos.get(project.id).push(repo);
        for (const card of cards.filter((card) => card.project_id === project.id))
          card.missingRepo = false;
        return accept({ repo });
      }
    }
    if (path.startsWith('cards/') && card) {
      if (!resource && method === 'PATCH' && body.body?.trim()) {
        Object.assign(card, { body: body.body, missingBody: false });
        return accept({ card });
      }
      if (
        resource === 'agent-config' &&
        method === 'PATCH' &&
        body.runner_selector?.runner_id === 'runner'
      ) {
        Object.assign(card, {
          agent_config: { ...card.agent_config, ...body },
          missingRunner: false,
        });
        return accept({ card });
      }
      if (
        resource === 'runs' &&
        method === 'POST' &&
        !automation.paused &&
        card.body &&
        repos.get(card.project_id).length &&
        card.agent_config.runner_selector?.runner_id
      ) {
        const run = enqueue(card, 'codex-cli');
        const queued = { ...run };
        dispatch(card, run, 'running');
        run.result = { summary: 'Codex bearbeitet die Suche.' };
        return accept({ run: queued });
      }
      if (
        resource === 'pull-request' &&
        action === 'accept' &&
        method === 'POST' &&
        body.sha === reviewSha &&
        body.url === reviewUrl &&
        body.base === 'main' &&
        body.checks === 'success'
      ) {
        Object.assign(card, { accepted: true, role: 'done' });
        return accept({ card });
      }
    }
    if (path.startsWith('runs/') && run && method === 'POST') {
      const card = cards.find((c) => c.id === run.card_id);
      if (resource === 'input' && run.status === 'needs_input' && body.text?.trim()) {
        run.status = 'succeeded';
        comments[card.id].push({ id: 'answer', kind: 'answer', body: body.text });
        dispatch(card, enqueue(card, run.executor), 'preparing');
        return accept({ run });
      }
      if (resource === 'rework' && run.status === 'succeeded' && body.feedback?.trim()) {
        (comments[card.id] ??= []).push({ id: 'rework', kind: 'comment', body: body.feedback });
        return accept({ run: enqueue(card, run.executor) });
      }
    }
    if (path === 'connections' && method === 'POST' && body.secret?.length >= 8) {
      if (body.type === 'sentry') {
        assert.deepEqual(body.config, {
          organization: 'demo-org',
          sentryProject: 'frontend',
          project: spaces[0].id,
        });
      }
      const account = {
        ...makeConnection(body.type, body.name),
        config: body.config,
        status: 'unchecked',
      };
      connections.push(account);
      return accept({ connection: account });
    }
    if (path.startsWith('connections/') && connection) {
      if (method === 'POST' && resource === 'check') {
        connection.status = 'ok';
        return accept({ connection });
      }
      if (method === 'DELETE' && !resource) {
        connections.splice(connections.indexOf(connection), 1);
        return accept({});
      }
    }
    return null;
  };
  const cardDefaults = () => ({
    role: 'backlog',
    status: null,
    blocked: false,
    priority: 'mittel',
    created_at: now.toISOString(),
    agent_config: {},
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.route('**/*', (r) => {
    const request = r.request();
    const url = new URL(request.url());
    if (practice && (url.origin !== 'http://runlane.test' || url.pathname.startsWith('/api/'))) {
      errors.push('Practice must not use a network service: ' + url.pathname);
      return r.abort();
    }
    if (url.origin !== 'http://runlane.test') return r.abort();
    const p = url.pathname;
    if (p === '/api/events') return r.fulfill({ status: 204 });
    if (p.startsWith('/api/')) {
      const method = request.method();
      const path = p.slice(5);
      if (method === 'GET') return r.fulfill({ json: get(path, url.searchParams) });
      const result = mutate(method, path, request.postDataJSON() ?? {});
      return result
        ? r.fulfill({ json: result })
        : r.fulfill({ status: 422, json: { error: { code: 'common.validation' } } });
    }
    const f =
      appBuild +
      (p.startsWith('/assets/') || p.startsWith('/design/') || p === '/icon.svg'
        ? p
        : '/index.html');
    return r.fulfill({ path: f });
  });
  // Two consecutive app frames must be identical before checking the saved reference.
  const capture = async (doc, name) => {
    let previous = await doc.screenshot();
    for (let i = 0; i < 5; i++) {
      const current = await doc.screenshot();
      if (previous.equals(current)) return current;
      previous = current;
    }
    throw new Error('Unstable screenshot: ' + name);
  };
  // The catalogue is generated independently by reference-states.mjs. A case
  // counts as compared only when every mapped app action completed successfully.
  const referenceDir = resolve(process.env.VISUAL_REFERENCE ?? resolve(dir, 'reference'));
  const catalogue = JSON.parse(fs.readFileSync(resolve(referenceDir, 'states.json'), 'utf8'));
  if (process.argv.includes('--approved')) {
    const inventory = buildRegistry(resolve(referenceDir, 'states.json'));
    const changed = inventory.cases.filter((row) => !row.matchesOriginal).map((row) => row.key);
    assert.deepEqual(
      changed,
      [],
      'Reference hashes do not match the recorded HTML captures: ' + changed.join(', '),
    );
    assert.deepEqual(catalogue.args, args);
    assert.equal(catalogue.browser, b.version());
  }
  fs.writeFileSync(
    resolve(dir, 'states-environment.json'),
    JSON.stringify(
      {
        mode: practice ? 'practice' : 'live',
        browser: b.version(),
        referenceBrowser: catalogue.browser,
        referenceArgs: catalogue.args ?? null,
        args,
        deviceScaleFactor: 1.5,
        locale: 'de-DE',
        timezone: 'Europe/Berlin',
        clock: now.toISOString(),
        appBuild,
        referenceDir,
        reference,
      },
      null,
      2,
    ),
  );
  const taskPaths = Object.fromEntries(
    examples.map((t) => [t.key, `/tasks/${spaces[t.p].slug}/${t.id}`]),
  );
  const paths = {
    home: '/',
    inbox: '/inbox',
    board: '/board',
    agents: '/agents',
    apps: '/integrations',
    ...taskPaths,
  };
  const productNames = catalogue.inventory.products;
  const unsupported = [];
  const previewByViewport = new Map();
  const cropPreview = async () => {
    const box = await ref.locator('.sample').boundingBox();
    assert(box, 'Missing reference review preview');
    const source = (await ref.screenshot()).toString('base64');
    const image = await stats.evaluate(
      async ({ source, box, scale }) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + source;
        await img.decode();
        const canvas = document.createElement('canvas');
        const x = Math.round(box.x * scale);
        const y = Math.round(box.y * scale);
        canvas.width = Math.round((box.x + box.width) * scale) - x;
        canvas.height = Math.round((box.y + box.height) * scale) - y;
        canvas.getContext('2d').drawImage(img, -x, -y);
        return canvas.toDataURL();
      },
      { source, box, scale: 1.5 },
    );
    return { image, size: { width: box.width, height: box.height } };
  };
  const filter = process.env.VISUAL_CASE ? new RegExp(process.env.VISUAL_CASE) : null;
  const cases = catalogue.reference.filter(
    ({ name, width }) => !filter || filter.test(name) || filter.test(`${name}@${width}`),
  );
  assert(cases.length, 'No state comparison cases match VISUAL_CASE');
  if (process.env.VISUAL_VERIFY_GOOGLE_SCOPE === '1') {
    fixture = reset();
    fixture.connections.find((account) => account.type === 'google').scopes = [
      'https://www.googleapis.com/auth/drive.readonly',
    ];
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto('http://runlane.test/integrations');
    await page.getByRole('article').filter({ hasText: 'Google Kalender' }).waitFor();
    const managed = page.locator('.product').filter({
      has: page.getByRole('heading', { name: /^(Gmail|Google Kalender)$/ }),
    });
    assert.equal(await managed.count(), 2);
    for (const product of await managed.all()) {
      assert.equal(await product.getByText('Verbunden', { exact: true }).count(), 0);
    }
    await page.getByRole('button', { name: 'Verbunden', exact: true }).click();
    await page.getByRole('heading', { name: 'GitHub', exact: true }).waitFor();
    await managed.first().waitFor({ state: 'hidden', timeout: 15000 });
    assert.equal(await managed.count(), 0);
    fs.writeFileSync(
      resolve(dir, 'google-drive-only.json'),
      JSON.stringify(
        { scope: 'drive.readonly', gmailConnected: false, calendarConnected: false },
        null,
        2,
      ),
    );
    console.log('CHECKED Drive-only Google consent');
  }
  const notices = {
    paused: 'Neue Läufe pausiert',
    resumed: 'Neue Läufe zugelassen',
    'start-paused': 'Neue Läufe pausiert',
    started: practice ? 'Simulierter Lauf gestartet' : 'Lauf in der Warteschlange',
    'answer-empty': 'Bitte eine Antwort eingeben.',
    'yes-sent': practice ? 'Antwort gespeichert · Demo' : 'Antwort wurde gespeichert.',
    'no-sent': practice ? 'Antwort gespeichert · Demo' : 'Antwort wurde gespeichert.',
    'draft-created': 'Entwurf im Board gespeichert',
  };
  const writeReport = () =>
    fs.writeFileSync(
      resolve(dir, 'states-measurements.json'),
      JSON.stringify(
        {
          total: cases.length,
          remaining: cases.length - report.length - unsupported.length,
          compared: report,
          open: unsupported,
          errors,
        },
        null,
        2,
      ),
    );
  for (const entry of cases) {
    const { name, view, actions, width, height, file } = entry;
    const key = `${name}-${width}`;
    const previousErrorCount = errors.length;
    let attempted = 'initial view';
    let frozen = false;
    try {
      fixture = reset(view);
      await page.setViewportSize({ width, height });
      if (!practice && view === 'review') {
        const viewport = `${width}x${height}`;
        if (!previewByViewport.has(viewport)) {
          await ref.setViewportSize({ width, height });
          await ref.goto('http://reference.test/');
          await ref.addStyleTag({ content: '* {transition:none!important}' });
          await ref.evaluate(() => render('review'));
          await ref.evaluate(() => document.fonts.ready);
          const after = await cropPreview();
          await ref.evaluate(() => run('mode0'));
          const before = await cropPreview();
          previewByViewport.set(viewport, { after, before });
        }
        const { after, before } = previewByViewport.get(viewport);
        previewSize = after.size;
        shot = after.image;
        beforeShot = before.image;
      }
      await page.goto('http://runlane.test' + base + paths[view]);
      await page.addStyleTag({ content: '* {transition:none!important}' });
      await page.waitForFunction(
        () =>
          document.querySelectorAll(
            'main .row,main .preview img,main .steps,main .ticket,main .product,main .job,main .notice,main .detail',
          ).length > 0,
        null,
        { timeout: 6000 },
      );
      const dialog = page.locator('dialog[open]');
      const main = page.locator('main');
      const button = (name) => page.getByRole('button', { name, exact: true });
      const product = (index) =>
        page.locator('.product').filter({
          has: page.getByRole('heading', {
            name: [
              'GitHub',
              'Gmail',
              'Google Kalender',
              'Linear',
              'Sentry',
              'n8n',
              'Google Drive',
              'Notion',
              'Jira',
            ][index],
            exact: true,
          }),
        });
      const click = (locator) => locator.click({ timeout: 15000 });
      const wait = (locator) => locator.waitFor({ timeout: 15000 });
      const freezeNotice = async () => {
        const notice = page.locator('#toast.show').filter({ hasText: notices[name] });
        await wait(notice);
        frozen = true;
        // Keep the observed confirmation visible while the renderer takes both frames.
        await page.clock.setFixedTime(now);
        await page.clock.pauseAt(new Date(+now + 1));
        assert(await notice.isVisible(), 'The confirmation expired before capture');
      };
      const confirmRemoval = async (target) => {
        const handle = (confirmation) => confirmation.accept();
        page.once('dialog', handle);
        try {
          await click(target);
        } finally {
          page.off('dialog', handle);
        }
      };
      const assertMutation = (method, path) => {
        // Offline actions have no HTTP mutation. Visible postconditions are checked
        // below, with the local state transitions covered in workspace.test.ts.
        if (practice) return;
        assert(
          fixture.mutations.some((m) => m.method === method && m.path === path),
          `Missing valid ${method} ${path}`,
        );
      };
      let previousAction;
      for (const action of actions) {
        attempted = action;
        if (action === 'search') {
          await click(page.locator('button.search'));
          await wait(dialog.locator('input#q'));
        } else if (action === 'query') {
          const response = practice
            ? null
            : page.waitForResponse(
                (response) => new URL(response.url()).searchParams.get('q') === 'Rad',
                { timeout: 5000 },
              );
          await dialog.locator('input#q').fill('Rad');
          await response;
          await wait(dialog.getByRole('link', { name: /RAD-42/ }));
        } else if (action === 'new') {
          await click(page.getByRole('button', { name: /Neue Aufgabe/i }).first());
          await wait(dialog.getByRole('textbox', { name: 'Titel' }));
        } else if (action === 'settings') {
          if (width <= 1000) await click(page.locator('header button.mob'));
          const nav = width <= 1000 ? dialog : page.locator('aside');
          await click(nav.getByRole('button', { name: 'Einstellungen', exact: true }));
          await wait(dialog.getByRole('heading', { name: 'Einstellungen' }));
          await wait(dialog.getByRole('button', { name: 'Agenten und Limits' }));
          await wait(
            dialog.getByRole('button', {
              name: practice ? 'Demo zurücksetzen' : 'Alle Einstellungen',
            }),
          );
        } else if (action === 'title') {
          await dialog.getByRole('textbox', { name: 'Titel' }).fill('Abfahrten speichern');
        } else if (/^step[0-2]$/.test(action)) {
          await click(page.locator('.step button').nth(Number(action.slice(4))));
          await wait(dialog);
          if (action === 'step1') await wait(dialog.getByRole('combobox', { name: 'GitHub' }));
        } else if (action === 'start') {
          await click(button('Lauf starten'));
          await wait(main.getByRole('link', { name: 'Lauf aktiv', exact: true }));
          assertMutation('POST', `cards/${prepareCard.id}/runs`);
        } else if (action === 'pause') {
          if (view === 'fix') {
            await click(
              page.locator((width <= 1000 ? '.dock' : 'aside') + ' a[href="' + base + '/agents"]'),
            );
          }
          const toggle = (
            practice ? await button('Neue Läufe zulassen').isVisible() : fixture.automation.paused
          )
            ? 'Neue Läufe zulassen'
            : 'Neue Läufe pausieren';
          await click(button(toggle));
          await wait(
            button(
              toggle === 'Neue Läufe zulassen' ? 'Neue Läufe pausieren' : 'Neue Läufe zulassen',
            ),
          );
          await wait(
            page.locator('#toast.show').filter({
              hasText:
                toggle === 'Neue Läufe pausieren' ? 'Neue Läufe pausiert' : 'Neue Läufe zugelassen',
            }),
          );
          assertMutation('PATCH', 'automation');
          if (view === 'fix') {
            await page.goBack();
            await wait(main.getByRole('heading', { name: 'Bereit für den ersten Lauf' }));
            assert(await button('Lauf starten').isDisabled());
          }
        } else if (action === 'yes' || action === 'no') {
          await click(button(action === 'yes' ? 'Ja, beibehalten' : 'Nur E-Mail'));
        } else if (action === 'reply') {
          const send = button('Antwort senden');
          await click(send);
          if (!previousAction) {
            await wait(
              page.locator('#toast.show').filter({ hasText: 'Bitte eine Antwort eingeben.' }),
            );
            assert.equal(fixture.mutations.length, 0, 'Empty replies must never be submitted');
          } else {
            await wait(main.getByRole('heading', { name: 'Guten Morgen, Alex' }));
            assertMutation('POST', 'runs/question/input');
          }
        } else if (action === 'collapse') {
          await click(page.locator('aside .wordmark button'));
          await wait(page.locator('.rl.slim'));
        } else if (action === 'menu') {
          await click(page.locator('header button.mob'));
          await wait(dialog);
        } else if (action.startsWith('cat')) {
          const index = catalogue.inventory.categories.indexOf(action);
          if (index < 0) throw new Error('Reference category missing');
          const filterButton = page.locator('.filters button').nth(index);
          await click(filterButton);
          await wait(filterButton.and(page.getByRole('button', { pressed: true })));
        } else if (/^app\d+$/.test(action)) {
          const index = Number(action.slice(3));
          if (productNames[index] == null) throw new Error('Reference product missing');
          await click(product(index).locator('button'));
          await wait(dialog);
        } else if (/^proj\d+$/.test(action)) {
          const projectIndex = Number(action.slice(4));
          if (width <= 1000) await click(page.locator('header button.mob'));
          const nav = width <= 1000 ? 'dialog[open] .sidebody a.nav' : 'aside .sidebody a.nav';
          await click(
            page.locator(nav).filter({ hasText: catalogue.inventory.projects[projectIndex] }),
          );
          await page.waitForURL(
            (url) => url.searchParams.get('project') === spaces[projectIndex].slug,
          );
          await wait(main.getByRole('heading', { name: 'Board', exact: true }));
        } else if (/^mode[02]$/.test(action)) {
          const modeButton = page.locator('.tabs button').nth(Number(action.slice(4)));
          await click(modeButton);
          await wait(modeButton.and(page.getByRole('button', { pressed: true })));
        } else if (action === 'accept' || action === 'revise') {
          await click(
            button(action === 'accept' ? 'Ergebnis abnehmen' : 'Nachbesserung anfordern'),
          );
          await wait(dialog);
        } else if (action === 'submit') {
          if (previousAction === 'title') {
            await click(dialog.getByRole('button', { name: 'Als Entwurf anlegen' }));
            await wait(main.getByText('Abfahrten speichern', { exact: true }));
            assertMutation('POST', 'projects/fahrplan/cards');
          } else if (previousAction === 'step0') {
            await dialog
              .getByRole('textbox', { name: 'Beschreibung' })
              .fill(
                'Zeige bei einer leeren Suche einen Hinweis und einen Link zum Zurücksetzen der Filter.',
              );
            await click(dialog.getByRole('button', { name: 'Speichern' }));
            await wait(main.getByRole('heading', { name: 'Beschreibung gespeichert' }));
            assertMutation('PATCH', `cards/${prepareCard.id}`);
          } else if (previousAction === 'step1') {
            await dialog
              .getByRole('combobox', { name: 'GitHub', exact: true })
              .selectOption('github:fahrplan/fahrplan-web');
            await click(
              dialog.getByRole('button', {
                name: practice ? 'Verbindung simulieren' : 'Repository verknüpfen',
              }),
            );
            await wait(main.getByRole('heading', { name: 'fahrplan-web', exact: true }));
            assertMutation('POST', 'projects/0/repos');
          } else if (previousAction === 'step2') {
            await dialog
              .getByRole('combobox', { name: 'Verfügbarer Runner' })
              .selectOption('runner');
            await click(dialog.getByRole('button', { name: 'Zuweisen' }));
            await wait(main.getByRole('heading', { name: 'Bereit für den ersten Lauf' }));
            assertMutation('PATCH', `cards/${prepareCard.id}/agent-config`);
          } else if (previousAction === 'accept') {
            await click(dialog.getByRole('button', { name: 'Karte abschließen' }));
            await dialog.waitFor({ state: 'hidden', timeout: 5000 });
            assertMutation('POST', `cards/${reviewCard.id}/pull-request/accept`);
          } else if (previousAction === 'revise') {
            await dialog
              .getByRole('textbox', { name: 'Auftrag an Claude Code' })
              .fill('Prüfe das Höhenprofil bei 390 Pixel Breite und hänge einen Screenshot an.');
            await click(
              dialog.getByRole('button', {
                name: practice ? 'Nachbesserung simulieren' : 'Nachbesserung anfordern',
              }),
            );
            await dialog.waitFor({ state: 'hidden', timeout: 5000 });
            assertMutation('POST', 'runs/review/rework');
          } else if (/^app\d+$/.test(previousAction)) {
            const index = Number(previousAction.slice(3));
            if (practice) {
              await click(
                dialog.getByRole('button', {
                  name: index < 3 ? 'Demo-Verbindung trennen' : 'Verbindung simulieren',
                }),
              );
              await wait(
                product(index).getByRole('button', {
                  name: index < 3 ? /Verbinden$/ : /Verwalten$/,
                }),
              );
            } else if (index === 0) {
              await confirmRemoval(
                dialog.getByRole('button', { name: 'Verbindung trennen', exact: true }),
              );
              await wait(product(index).getByRole('button', { name: /Verbinden$/ }));
              assertMutation('DELETE', 'connections/connection-github');
            } else if (index < 3) {
              await click(dialog.getByRole('button', { name: 'Dienst deaktivieren', exact: true }));
              await wait(product(index).getByRole('button', { name: /Verbinden$/ }));
              assertMutation(
                'POST',
                `plugins/${index === 1 ? 'gmail' : 'google-calendar'}/disable`,
              );
            } else {
              const type = productNames[index];
              if (['jira', 'n8n'].includes(type)) {
                await dialog
                  .getByRole('textbox', { name: /Cloud-Subdomain/ })
                  .fill('runlane-fixture');
              }
              if (type === 'sentry') {
                await dialog.getByLabel('Sentry-Organisationsslug').fill('demo-org');
                await dialog.getByLabel('Sentry-Projektslug').fill('frontend');
                await dialog
                  .getByRole('combobox', { name: 'Zielprojekt' })
                  .selectOption({ index: 1 });
              }
              if (type === 'jira')
                await dialog.getByRole('textbox', { name: /E-Mail/ }).fill('fixture@example.test');
              await dialog.locator('input[type="password"]').fill('offline-test-token');
              await click(dialog.getByRole('button', { name: 'Verbinden', exact: true }));
              await wait(product(index).getByRole('button', { name: /Verwalten$/ }));
              await wait(product(index).getByText('Verbunden', { exact: true }));
              await wait(dialog.getByRole('status').filter({ hasText: 'Lesezugriff' }));
              assertMutation('POST', 'connections');
              assertMutation('POST', `connections/connection-${type}/check`);
            }
            if (!practice && index >= 3)
              await click(dialog.getByRole('button', { name: 'Schließen', exact: true }));
          } else {
            throw new Error(`No verified production flow for ${previousAction}, submit`);
          }
          await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        } else {
          throw new Error(`No verified production flow for ${action}`);
        }
        previousAction = action;
      }
      if (notices[name]) {
        await freezeNotice();
      }
      // Match the catalogue viewport after using the app controls, including when a click scrolled.
      await page.mouse.move(0, 0);
      await page.evaluate((scrollY) => {
        window.scrollTo({ top: scrollY, left: 0, behavior: 'instant' });
        return document.fonts.ready;
      }, entry.scrollY ?? 0);
      await page.evaluate(() =>
        Promise.all(Array.from(document.images, (img) => img.decode().catch(() => {}))),
      );
      const actualPath = resolve(dir, `real-${key}.png`);
      const expectedPath = resolve(dir, `expected-${key}.png`);
      const diffPath = resolve(dir, `diff-${key}.png`);
      const actual = await capture(page, key);
      assert.equal(errors.length, previousErrorCount, 'Browser errors while reaching the state');
      fs.writeFileSync(actualPath, actual);
      fs.copyFileSync(resolve(referenceDir, file), expectedPath);
      const diff = JSON.parse(
        execFileSync('python3', ['-c', difference, actualPath, expectedPath, diffPath], {
          encoding: 'utf8',
        }),
      );
      const layout =
        !practice && process.argv.includes('--layout')
          ? await inspectLayout(ref, page, entry)
          : undefined;
      report.push({
        name,
        layout,
        width,
        height,
        status: diff.different ? 'different' : 'identical',
        different: diff.different,
        total: diff.total,
        mutations: fixture.mutations,
      });
      console.log('COMPARED', key, diff.different);
    } catch (error) {
      if (!b.isConnected() || page.isClosed()) throw error;
      const reason = attempted + ': ' + String(error.message).split('\n').slice(0, 4).join(' ');
      // Diagnostic only: this may show an intermediate state, never a comparison.
      await page
        .screenshot({
          path: resolve(dir, `attempt-${key}.png`),
          caret: 'hide',
          animations: 'disabled',
        })
        .catch(() => {});
      unsupported.push({ name, width, height, status: 'uncompared', reason });
      console.log('OPEN', key, reason);
    } finally {
      if (frozen && b.isConnected() && !page.isClosed()) {
        await page.clock.resume();
        await page.clock.setFixedTime(now);
      }
    }
    writeReport();
  }
  console.log(
    `Compared ${report.length} of ${cases.length}; ${unsupported.length} open; ${report.filter((r) => r.status === 'identical').length} identical.`,
  );
  if (unsupported.length || report.some((r) => r.different) || errors.length) process.exitCode = 1;
} finally {
  await b.close();
}
