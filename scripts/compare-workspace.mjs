/**
 * Compare the compiled workspace with the approved self-contained Runlane.html.
 * Run after the web build: node scripts/compare-workspace.mjs /path/to/Runlane.html
 * Both pages are offline. Example content exists only inside this browser test.
 */
/* global window, document, projects, tasks, render, Image, requestAnimationFrame */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const reference = process.argv[2] ?? 'docs/reference/Runlane.html';
assert(reference, 'Pass the approved Runlane.html as the first argument.');
const dir = resolve(process.argv[3] ?? 'test-results/comparison');
fs.mkdirSync(dir, { recursive: true });
const browserPath = process.env.CHROMIUM_PATH;
const reviewMedia = process.argv.includes('--review-media-en');
const locale = reviewMedia ? 'en-US' : 'de-DE';
const googlePlugins = ['gmail', 'google-calendar'].map((id) =>
  JSON.parse(fs.readFileSync(resolve('plugins', id, 'werkbank.plugin.json'), 'utf8')),
);
const googleScopes = googlePlugins.flatMap(({ connections }) =>
  connections.flatMap(({ scopes }) => scopes),
);
// Redraw complete frames on both sides. Partial rasterization can change the
// rounding of SVG edges when the app replaces a loading indicator with content.
const args = [
  '--disable-gpu-rasterization',
  '--disable-gpu',
  '--disable-partial-raster',
  '--run-all-compositor-stages-before-draw',
];
const b = await chromium.launch({ executablePath: browserPath, args });
try {
  const ctx = await b.newContext({
    deviceScaleFactor: 1.5,
    locale,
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
  const cards = examples.map((t) => ({
    title: reviewMedia && t.key === 'review' ? 'Improve the elevation profile' : t.title,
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
  }));
  const runs = cards
    .filter((c) => c.status === 'running')
    .map((card, i) => ({
      card,
      id: card.ref,
      executor: i ? 'claude-code' : 'codex-cli',
      status: 'running',
      started_at: new Date(+now - 1000 * (i ? 381 : 768)).toISOString(),
      activity: i ? 'editing' : 'tests',
    }));
  const url = 'https://github.com/radatlas.app/touren/pull/42';
  let shot, previewSize;
  const get = (p) => {
    if (p === 'auth/me') return { user: { name: 'Alex Keller', role: 'owner' } };
    if (p === 'projects') return { projects: spaces };
    if (p === 'workspace') return { cards };
    if (p === 'approvals') return { approvals: [] };
    if (p === 'runs') return { runs };
    if (p === 'automation') return { spent_today_usd: 4.28, daily_budget_usd: 15 };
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
            capabilities: { executors: ['claude-code', 'codex-cli'] },
          },
        ],
      };
    if (p === 'connections')
      return {
        connections: [
          { type: 'google', status: 'ok', scopes: googleScopes },
          { type: 'github', status: 'ok' },
        ],
      };
    if (p === 'plugins')
      return {
        plugins: googlePlugins.map(({ id, connections }) => ({
          plugin_id: id,
          enabled: true,
          description: { connections },
        })),
      };
    if (p.startsWith('projects/'))
      return {
        project: spaces.find((x) => x.slug === p.split('/')[1]),
        cards: [],
        columns: [],
        repos: p.includes('fahrplan') ? [] : [{ name: p.split('/')[1] + '-web' }],
      };
    if (p.endsWith('/review'))
      return {
        url,
        base: 'main',
        sha: '7a2bd01ab'.padEnd(40, '0'),
        previewPath: 'radatlas.app/touren/bergsee',
        previewSize,
        screenshots: { after: shot },
        checks: 'success',
        files: [1, 2, 3].map((i) => ({
          filename: 'file' + i,
          additions: 1,
          deletions: i === 3 ? 0 : 1,
        })),
      };
    if (p.endsWith('/runs'))
      return {
        runs: p.includes('RAD-42')
          ? [
              {
                id: 'review',
                status: 'succeeded',
                executor: 'claude-code',
                result: {
                  revision: '7a2bd01ab'.padEnd(40, '0'),
                  pr_url: url,
                  summary: reviewMedia
                    ? 'Axis and tooltip now show elevation in metres.'
                    : 'Achse und Tooltip zeigen die Höhe jetzt in Metern an.',
                  tests: {
                    passed: true,
                    output: reviewMedia
                      ? '12 of 12 tests passed\nAxis unit visible\nTooltip shows metres'
                      : '12 von 12 Tests bestanden\nEinheit an der Achse sichtbar\nTooltip zeigt Meter an',
                  },
                  open_points: [reviewMedia ? 'Mobile view pending' : 'Mobile Ansicht ungeprüft'],
                },
              },
            ]
          : [],
        waiting_for: [],
        capacity: { status: 'offline', executor: 'codex-cli' },
      };
    if (p.startsWith('cards/'))
      return {
        card: {
          ...cards.find((c) => c.ref === p.split('/')[1]),
          body: '',
          priority: 'mittel',
          agent_config: {},
          kind: 'code',
          created_at: '2026-12-16T08:02:00Z',
          pr: p.includes('RAD-42') ? { url, number: 42, state: 'open' } : null,
        },
        comments: [],
        events: [{ type: 'start_blocked', created_at: '2026-12-16T08:10:00Z' }],
      };
    return {};
  };
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 100));
  });
  await page.route('**/*', (r) => {
    let p = new URL(r.request().url()).pathname;
    if (p === '/api/events') return r.fulfill({ status: 204 });
    if (p.startsWith('/api/')) return r.fulfill({ json: get(p.slice(5)) });
    const f =
      resolve(process.env.VISUAL_DIST ?? 'apps/web/dist') +
      (p.startsWith('/assets/') || p.startsWith('/design/') || p === '/icon.svg'
        ? p
        : '/index.html');
    return r.fulfill({ path: f });
  });
  // Wait for rasterization to settle independently on both pages. No pixel
  // tolerance: two consecutive frames from the same document must be identical.
  const capture = async (doc, file) => {
    let previous = await doc.screenshot();
    for (let i = 0; i < 5; i++) {
      const current = await doc.screenshot();
      if (previous.equals(current)) {
        fs.writeFileSync(resolve(dir, file), current);
        return current;
      }
      previous = current;
    }
    throw new Error('Unstable screenshot: ' + file);
  };
  const geom = () =>
    [
      ...document.querySelectorAll(
        'aside,aside .nav,aside small,header,.crumb,.tools,main,.hero,.welcome,.sectiontitle,.grid,.row,.job,.tile,.taskmeta,.notice,.steps,.step,.start,.property,.pad,.tabs,.preview,.test,.decide,.meta,.lane,.ticket,.filters,.product,.dock',
      ),
    ]
      .filter((e) => e.offsetWidth)
      .map((e) => [
        e.className || e.tagName,
        e.innerText?.trim().slice(0, 22).replaceAll('\n', ' '),
        ...['x', 'y', 'width', 'height'].map((k) => +e.getBoundingClientRect()[k].toFixed(2)),
      ]);
  for (let w of [1440, 390]) {
    for (let [k, path] of Object.entries({
      home: '/',
      fix: '/tasks/fahrplan/FAH-24',
      review: '/tasks/radatlas/RAD-42',
      board: '/board',
      apps: '/integrations',
      inbox: '/inbox',
      agents: '/agents',
    })) {
      if (reviewMedia && k !== 'review') continue;
      await ref.setViewportSize({ width: w, height: w === 1440 ? 940 : 844 });
      await ref.evaluate((k) => {
        render('home');
        render(k);
      }, k);
      const height = Math.max(
        w === 1440 ? 940 : 844,
        Math.ceil(await ref.locator('main').evaluate((e) => e.getBoundingClientRect().bottom)) -
          (w === 1440 ? 0 : 10),
      );
      for (const p of [ref, page]) await p.setViewportSize({ width: w, height });
      // Measure at the target width, then load both documents at the final viewport.
      // No previous dialog state, scroll position or responsive layout can carry over.
      await ref.goto('http://reference.test/');
      await ref.evaluate((k) => {
        render('home');
        render(k);
      }, k);
      await ref.evaluate(() => document.fonts.ready);
      await ref.addStyleTag({ content: '* {transition:none!important}' });
      if (k === 'review') {
        const box = await ref.locator('.sample').boundingBox();
        previewSize = { width: box.width, height: box.height };
        // A PR supplies a PNG, whereas the mockup embeds an HTML example. Capture only
        // that example in device pixels. A CSS clip rounds to whole CSS pixels first.
        const source = (await ref.screenshot()).toString('base64');
        shot = await stats.evaluate(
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
          { source, box, scale: await ref.evaluate(() => window.devicePixelRatio) },
        );
      }
      await page.goto('http://runlane.test' + path);
      await page.addStyleTag({ content: '* {transition:none!important}' });
      await page.waitForFunction(
        () =>
          document.querySelectorAll(
            'main .row,main .preview img,main .steps,main .ticket,main .product,main .job',
          ).length > 0,
      );
      await page.evaluate(() => Promise.all(Array.from(document.images, (img) => img.decode())));
      await page.evaluate(() => document.fonts.ready);
      // Force layout at the final viewport with all font and image resources
      // already present, regardless of which document finished loading first.
      await Promise.all(
        [ref, page].map(async (doc) => {
          await doc.setViewportSize({ width: w, height: height + 1 });
          await doc.setViewportSize({ width: w, height });
          await doc.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(() => done())),
              ),
          );
        }),
      );
      if (reviewMedia) {
        assert.equal(await page.locator('html').getAttribute('lang'), 'en');
        assert.equal(await page.locator('main .preview img').count(), 1);
        await capture(page, 'review-' + w + '.png');
        continue;
      }
      const arr = await page.evaluate(geom),
        expected = await ref.evaluate(geom);

      const key = k + w;
      fs.writeFileSync(resolve(dir, 'g' + key + '.json'), JSON.stringify({ arr, expected }));
      const actual = await capture(page, 'real' + key + '.png');
      const design = await capture(ref, 'expected' + key + '.png');
      const diff = await stats.evaluate(
        async (inputs) => {
          const [a, b] = await Promise.all(
            inputs.map(async (input) => {
              const img = new Image();
              img.src = 'data:image/png;base64,' + input;
              await img.decode();
              const canvas = document.createElement('canvas');
              canvas.width = img.width;
              canvas.height = img.height;
              const c = canvas.getContext('2d');
              c.drawImage(img, 0, 0);
              return c.getImageData(0, 0, img.width, img.height).data;
            }),
          );
          if (a.length !== b.length) throw new Error('Different bitmap sizes');
          let different = 0;
          const canvas = document.createElement('canvas');
          const source = new Image();
          source.src = 'data:image/png;base64,' + inputs[0];
          await source.decode();
          canvas.width = source.width;
          canvas.height = source.height;
          const c = canvas.getContext('2d');
          const pixels = c.createImageData(canvas.width, canvas.height);
          for (let i = 0; i < a.length; i += 4)
            if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
              different++;
              pixels.data[i] = 230;
              pixels.data[i + 1] = 57;
              pixels.data[i + 2] = 20;
              pixels.data[i + 3] = 255;
            }
          c.putImageData(pixels, 0, 0);
          return { different, total: a.length / 4, bitmap: canvas.toDataURL().split(',')[1] };
        },
        [actual.toString('base64'), design.toString('base64')],
      );
      fs.writeFileSync(resolve(dir, 'diff' + key + '.png'), Buffer.from(diff.bitmap, 'base64'));
      const maxOffset =
        arr.length === expected.length
          ? Math.max(
              ...arr.flatMap((v, i) => v.slice(2).map((n, j) => Math.abs(n - expected[i][j + 2]))),
            )
          : null;
      const row = {
        view: k,
        width: w,
        height,
        different: diff.different,
        total: diff.total,
        regions: arr.length,
        referenceRegions: expected.length,
        maxOffset,
      };
      console.log(row);
      report.push(row);
    }
  }
  if (reviewMedia) assert.deepEqual(errors, []);
  else {
    fs.writeFileSync(resolve(dir, 'measurements.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(
      resolve(dir, 'environment.json'),
      JSON.stringify(
        {
          browser: b.version(),
          args,
          deviceScaleFactor: 1.5,
          locale,
          timezone: 'Europe/Berlin',
          font: 'Inter',
          reference,
          clock: now.toISOString(),
        },
        null,
        2,
      ),
    );
    assert.deepEqual(errors, []);
    for (const row of report) {
      assert.equal(row.regions, row.referenceRegions, row.view);
      if (!process.argv.includes('--report-only')) {
        assert.equal(row.different, 0, JSON.stringify(row));
        assert.equal(row.maxOffset, 0, JSON.stringify(row));
      }
    }
  }
} finally {
  await b.close();
}
