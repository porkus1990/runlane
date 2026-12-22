/** Offline browser measurements and live-update verification against a real test server. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { createTestApp, loginOwner } from '../apps/server/src/testing/app.ts';

const size = 1000;
const pilot = process.argv.includes('--pilot');
const attempts = Number(process.env['OVERVIEW_TRIALS'] ?? 100);
const phase = process.env['OVERVIEW_PHASE'] ?? 'all';
assert.ok(['all', 'live', 'timing'].includes(phase), 'OVERVIEW_PHASE must be all, live or timing.');
assert.ok(Number.isInteger(attempts) && attempts > 0);
const dist = resolve(process.env['VISUAL_DIST'] ?? 'apps/web/dist');
assert.ok(existsSync(join(dist, 'index.html')), `Build the web app first: ${dist}`);
const executablePath = process.env['CHROMIUM_PATH'] ?? '/usr/bin/chromium';
const dir = await mkdtemp(join(tmpdir(), 'runlane-overview-'));
const app = await createTestApp(
  { WERKBANK_DATA: dir, WERKBANK_BACKUP: '0', WERKBANK_WEB_DIST: dist },
  undefined,
  async () => {
    throw new Error('External requests are disabled in this fixture.');
  },
);
let browser;
const projectName = 'Synthetic Overview';
const secretProjectName = 'Synthetic Foreign Project';
const secretTitle = 'SYNTHETIC FOREIGN TITLE';
const slug = 'synthetic-overview';
const cardHeading = '.panel.ticket h3';
const expectedTile = `.projectgrid a.tile[href="/board?project=${slug}"]`;

try {
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const backgroundListeners = app.ctx.events.size;
  const ownerCookies = await loginOwner(app);
  async function endpoint(method, url, cookies, status, payload) {
    const response = await app.inject({
      method,
      url: `/api${url}`,
      cookies,
      ...(payload === undefined ? {} : { payload }),
    });
    assert.equal(response.statusCode, status, `${method} ${url}: ${response.body.slice(0, 200)}`);
    return response;
  }
  const owner = (...args) => endpoint(args[0], args[1], ownerCookies, args[2], args[3]);
  const { project, columns } = (
    await owner('POST', '/projects', 201, { slug, name: projectName })
  ).json();
  const other = (
    await owner('POST', '/projects', 201, { slug: 'synthetic-foreign', name: secretProjectName })
  ).json();
  const { repos, db } = app.ctx;
  const cards = db.$client.transaction(() => {
    const made = [];
    for (let i = 0; i < size; i += 1) {
      const card = repos.cards.create({
        project_id: project.id,
        title: `Fixture card ${i}`,
        body: 'Synthetic task description. '.repeat(5),
        column_id: columns[0].id,
      });
      if (i < 520)
        repos.runs.create({
          card_id: card.id,
          status: 'succeeded',
          attempt: 1,
          executor: 'fixture',
          prompt: 'Synthetic prompt.',
        });
      made.push({ id: card.id, title: card.title });
    }
    repos.cards.create({
      project_id: other.project.id,
      title: secretTitle,
      column_id: other.columns[0].id,
    });
    return made;
  })();
  browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  const settings = {
    baseURL: origin,
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: 'block',
  };
  const enter = (context, cookies) =>
    context.addCookies(
      Object.entries(cookies).map(([name, value]) => ({ name, value, url: origin })),
    );
  async function verifyLive() {
    let liveContext;
    try {
      const memberIdentity = {
        name: 'Synthetic Member',
        email: 'member@example.test',
        password: 'synthetic-example-password',
      };
      const { id: memberId } = (await owner('POST', '/team', 201, memberIdentity)).json();
      const membershipUrl = `/team/${memberId}/projects/${project.id}`;
      await owner('PUT', membershipUrl, 204, { role: 'viewer' });
      const memberLogin = async () => {
        const response = await endpoint('POST', '/auth/login', {}, 200, {
          email: memberIdentity.email,
          password: memberIdentity.password,
        });
        return Object.fromEntries(response.cookies.map(({ name, value }) => [name, value]));
      };
      // The live-update probe intercepts only reconnection; timed navigation has no interception.
      const member = await browser.newContext(settings);
      liveContext = member;
      member.setDefaultTimeout(20_000);
      let memberCookies = await memberLogin();
      await enter(member, memberCookies);
      const { sessions } = (await endpoint('GET', '/auth/sessions', memberCookies, 200)).json();
      const browserSession = sessions.find((session) => session.current);
      assert.ok(browserSession, 'Expected one active member session.');
      const page = await member.newPage();
      const navigations = [];
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) navigations.push(frame.url());
      });
      let holdReconnect;
      let streamRequests = 0;
      await page.route('**/api/events', async (route) => {
        streamRequests += 1;
        if (holdReconnect) await holdReconnect;
        await route.continue();
      });
      await page.goto(`/board?project=${slug}`);
      await page.waitForFunction(
        ({ heading, size }) => globalThis.document.querySelectorAll(heading).length === size,
        { heading: cardHeading, size },
      );
      assert.equal(await page.getByText(secretTitle, { exact: true }).count(), 0);
      assert.equal(await page.getByRole('option', { name: secretProjectName }).count(), 0);
      async function waitForStreamCount(count) {
        const deadline = Date.now() + 5000;
        while (app.ctx.events.size !== backgroundListeners + count && Date.now() < deadline)
          await sleep(20);
        assert.equal(
          app.ctx.events.size,
          backgroundListeners + count,
          'Unexpected number of open browser streams.',
        );
      }
      await waitForStreamCount(1);

      const onlineUpdates = 40;
      const totalUpdates = 100;
      const expected = [];
      async function update(from, to) {
        for (let i = from; i < to; i += 1) {
          const title = `${i < onlineUpdates ? 'Live' : 'Reconnect'} update ${i}`;
          await owner('PATCH', `/cards/${cards[i].id}`, 200, { title });
          expected.push(title);
        }
      }
      async function waitForTitles() {
        await page.waitForFunction(
          ({ heading, expected, size }) => {
            const titles = new Set(
              Array.from(globalThis.document.querySelectorAll(heading), (e) => e.textContent),
            );
            return titles.size === size && expected.every((title) => titles.has(title));
          },
          { heading: cardHeading, expected, size },
        );
      }
      await update(0, onlineUpdates);
      await waitForTitles();
      const navigationCount = navigations.length;
      const streamCount = streamRequests;
      const reconnect = Promise.withResolvers();
      holdReconnect = reconnect.promise;
      app.ctx.live.revoke('session', browserSession.id);
      try {
        await waitForStreamCount(0);
        await update(onlineUpdates, totalUpdates);
        await waitForStreamCount(0);
      } finally {
        holdReconnect = undefined;
        reconnect.resolve();
      }
      await waitForTitles();
      assert.ok(streamRequests > streamCount);
      assert.equal(
        navigations.length,
        navigationCount,
        'A full page reload would mask an SSE catch-up defect.',
      );
      console.log(
        JSON.stringify({
          probe: 'live-update-and-reconnection',
          cards: size,
          live: onlineUpdates,
          missedDuringDisconnect: totalUpdates - onlineUpdates,
          verified: expected.length,
          reconnects: streamRequests - streamCount,
        }),
      );

      await owner('PUT', membershipUrl, 204, { role: null });
      await page.waitForURL('**/login');
      assert.equal(await page.locator(cardHeading).count(), 0);
      await endpoint('GET', '/workspace?view=compact', memberCookies, 401);
      memberCookies = await memberLogin();
      await enter(member, memberCookies);
      const available = (await endpoint('GET', '/projects', memberCookies, 200)).json();
      assert.equal(available.projects.length, 0);
      const renewedWorkspace = (
        await endpoint('GET', '/workspace?view=compact', memberCookies, 200)
      ).json();
      assert.deepEqual(renewedWorkspace.rows, []);
      await endpoint('GET', `/projects/${slug}/board?view=compact`, memberCookies, 403);
      await endpoint('GET', `/cards/${cards[0].id}`, memberCookies, 403);
      await page.goto(`/board?project=${slug}`);
      await page.waitForSelector('.lanes');
      assert.equal(await page.locator(cardHeading).count(), 0);
      console.log(
        JSON.stringify({
          probe: 'membership-revocation',
          oldSession: '401 and redirected to login',
          renewedSession: '403 on project and card, empty workspace',
          staleCards: 0,
          visibleForeignProjects: 0,
        }),
      );
    } finally {
      await liveContext?.close();
    }
  }

  async function measureTiming() {
    const timing = await browser.newContext(settings);
    timing.setDefaultTimeout(20_000);
    await enter(timing, ownerCookies);
    const overview = await timing.newPage();
    const scores = [];
    const resources = [];
    async function sample(overview) {
      await overview.goto('/', { waitUntil: 'commit' });
      const ready = await overview.waitForFunction(
        ({ expectedTile, projectName }) => {
          const tile = globalThis.document.querySelector(expectedTile);
          const badge = tile?.querySelector('.projfoot .pill');
          const filter = globalThis.document.querySelector(
            '.grid .sectiontitle button[aria-pressed]',
          );
          const boardLink = globalThis.document.querySelector('.sectiontitle a[href="/board"]');
          const shown = (element) =>
            element &&
            element.getClientRects().length > 0 &&
            globalThis.getComputedStyle(element).visibility === 'visible';
          if (
            tile?.querySelector('strong')?.textContent?.trim() !== projectName ||
            !shown(badge) ||
            !badge.textContent?.trim() ||
            !shown(filter) ||
            filter.disabled ||
            !shown(boardLink)
          )
            return false;
          return performance.now();
        },
        { expectedTile, projectName },
      );
      const ms = await ready.jsonValue();
      resources.push(
        await overview.evaluate(() => {
          const entries = performance.getEntriesByType('resource');
          return {
            requests: entries.length,
            api: entries.filter((e) => new URL(e.name).pathname.startsWith('/api/')).length,
            transferred: entries.reduce((n, e) => n + e.transferSize, 0),
          };
        }),
      );
      await ready.dispose();
      return ms;
    }
    const cold = [];
    if (pilot) {
      for (let i = 0; i < 10; i++) {
        const fresh = await browser.newContext(settings);
        try {
          await enter(fresh, ownerCookies);
          cold.push(await sample(await fresh.newPage()));
        } finally {
          await fresh.close();
        }
      }
    }
    for (let i = 0; i < attempts; i++) scores.push(await sample(overview));

    const filter = overview.locator('.grid .sectiontitle button[aria-pressed]');
    await filter.click();
    assert.equal(await filter.getAttribute('aria-pressed'), 'true');
    await overview.locator(expectedTile).click();
    await overview.waitForURL(`**/board?project=${slug}`);
    const sorted = [...scores].sort((a, b) => a - b);
    const coldSorted = cold.slice().sort((a, b) => a - b);
    const coldMedianMs = pilot ? (coldSorted[4] + coldSorted[5]) / 2 : null;
    const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1];
    const underOneSecond = scores.filter((score) => score < 1000).length;
    console.log(
      JSON.stringify({
        probe: 'overview-navigation',
        chromium: browser.version(),
        trials: attempts,
        cards: size,
        seededRuns: 520,
        fixture: 'one visible measurement project plus one one-card control project',
        viewport: settings.viewport,
        firstMs: +scores[0].toFixed(1),
        p95Ms: +p95Ms.toFixed(1),
        underOneSecond,
        targetPassed:
          attempts === 100 && (pilot ? p95Ms < 800 && coldMedianMs < 1000 : underOneSecond >= 95),
        ...(pilot && {
          phase: 'pilot',
          coldMedianMs,
          coldContextMs: cold,
          navigationMs: scores,
          resources,
          node: process.version,
          platform: process.platform,
          arch: process.arch,
        }),
      }),
    );
    await timing.close();
  }

  // Keep the measurements available even if a separate correctness probe fails.
  if (phase !== 'timing') {
    try {
      await verifyLive();
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  }
  if (phase !== 'live') {
    await measureTiming();
    if (pilot) await measureTiming();
  }
} finally {
  await browser?.close();
  await app.close();
  await rm(dir, { recursive: true, force: true });
}
