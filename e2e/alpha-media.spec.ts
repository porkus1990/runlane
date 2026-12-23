import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
const views = [
  { name: 'overview', path: '/' },
  { name: 'board', path: '/projects/radatlas' },
  { name: 'card', path: '/projects/radatlas/RADATLAS-1' },
  { name: 'agents', path: '/agents' },
  { name: 'review', path: '/projects/radatlas/RADATLAS-1' },
] as const;
const demoView = { name: 'demo', path: '/demo' } as const;

async function installSyntheticFixtures(page: Page, mediaCardId: string, view: string) {
  await page.route('**/api/runners', (route) =>
    route.fulfill({
      json: {
        runners: [
          {
            id: 'media-runner',
            name: 'Alpha-Test-Runner',
            kind: 'remote',
            token_id: null,
            capabilities: {
              executors: ['claude-code', 'codex-cli'],
              os: 'linux',
              tools: ['git'],
              labels: ['synthetic'],
            },
            limits: { max_parallel: 1, resources: {} },
            status: 'online',
            last_seen_at: '2026-12-13T00:00:00.000Z',
            version: 'alpha-fixture',
          },
        ],
      },
    }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({
      json: {
        rules: [],
        executors: {
          'claude-code': {
            models: ['synthetic-claude'],
            small: 'synthetic-claude',
            default: 'synthetic-claude',
            strong: 'synthetic-claude',
          },
          'codex-cli': {
            models: ['synthetic-codex'],
            small: 'synthetic-codex',
            default: 'synthetic-codex',
            strong: 'synthetic-codex',
          },
        },
      },
    }),
  );
  await page.route('**/api/connections/claude-login', (route) =>
    route.fulfill({ json: { status: 'ok' } }),
  );
  await page.route('**/api/connections/codex-login', (route) =>
    route.fulfill({ json: { status: 'ok' } }),
  );
  await page.route('**/api/cards/RADATLAS-1', async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    if (view === 'review') {
      detail.card.pr = {
        number: 42,
        url: 'https://github.com/example/alpha-test/pull/42',
        state: 'open',
        checks: 'success',
      };
    } else {
      detail.comments.push({
        id: 'media-question',
        author: 'agent:fixture',
        kind: 'question',
        body: 'Welche Einheit soll angezeigt werden, m oder ft?',
        created_at: '2026-12-13T00:00:00.000Z',
      });
    }
    await route.fulfill({ response, json: detail });
  });
  await page.route(`**/api/cards/${mediaCardId}/pull-request/review`, (route) =>
    route.fulfill({
      json: {
        sha: 'synthetic42abcdef',
        base: 'main',
        checks: 'success',
        url: 'https://github.com/example/alpha-test/pull/42',
        files: [
          {
            filename: 'src/height.ts',
            additions: 2,
            deletions: 1,
            patch: '-return value;\n+return `${value} m`;',
          },
        ],
      },
    }),
  );
}

test.describe('alpha media (explicit capture)', () => {
  test.describe.configure({ mode: 'serial' });
  let projectId: string | undefined;

  test.beforeAll(async ({ request }) => {
    const created = await request.post('/api/projects', {
      data: {
        slug: 'radatlas',
        name: 'Radatlas',
        description: 'Synthetisches Beispielprojekt für die Runlane-Demo',
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { project, columns } = await created.json();
    projectId = project.id;
    const cards = [
      ['Höhenprofil verbessern', columns[0].id],
      ['Touren mit Freunden teilen', columns[1].id],
      ['Standortzugriff erklären', columns[2].id],
    ] as const;
    for (const [title, column_id] of cards) {
      const card = await request.post('/api/projects/radatlas/cards', {
        data: {
          title,
          column_id,
          body: '- [ ] Daten laden\n- [ ] Ergebnis prüfen',
        },
      });
      const cardBody = await card.json();
      expect(card.ok(), JSON.stringify(cardBody)).toBe(true);
    }
  });

  test.afterAll(async ({ request }) => {
    if (!projectId) return;
    const path = `/api/projects/${projectId}`;
    const archived = await request.patch(path, { data: { archived: true } });
    expect(archived.ok(), await archived.text()).toBe(true);
    const deleted = await request.delete(path, { data: { confirm: 'radatlas' } });
    expect(deleted.status()).toBe(204);
  });

  for (const language of ['de', 'en'] as const) {
    for (const width of [390, 1440] as const) {
      for (const view of views) {
        test(`${language} · ${width}px · ${view.name}`, async ({ page }, testInfo) => {
          const response = await page.request.get('/api/cards/RADATLAS-1');
          expect(response.ok()).toBe(true);
          const {
            card: { id },
          } = await response.json();
          await installSyntheticFixtures(page, id, view.name);
          await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
          await page.addInitScript(
            (locale) => localStorage.setItem('runlane.language', locale),
            language,
          );
          await page.setViewportSize({ width, height: 900 });
          await page.goto(view.path);
          await expect(page.locator('html')).toHaveAttribute('lang', language);
          await expect(page.locator('body')).toBeVisible();
          await page.addStyleTag({
            content: '*,*::before,*::after{animation:none!important;transition:none!important}',
          });
          await page.evaluate(() => document.fonts.ready);
          if (view.name === 'overview')
            await expect(
              page.getByRole('main').getByText('Radatlas', { exact: true }).first(),
            ).toBeVisible();
          if (view.name === 'board')
            await expect(page.getByText('Höhenprofil verbessern', { exact: true })).toBeVisible();
          if (view.name === 'card' || view.name === 'review') {
            await expect(
              page.getByRole('dialog').getByRole('textbox', { name: /^(Titel|Title)$/ }),
            ).toHaveValue('Höhenprofil verbessern');
          }
          if (view.name === 'card') {
            const question = page.getByRole('region', {
              name: /Rückfrage des Agenten|Agent question/,
            });
            await expect(question).toContainText(
              'Welche Einheit soll angezeigt werden, m oder ft?',
            );
          }
          if (view.name === 'review') {
            await page.getByRole('tab', { name: /Läufe|Runs/ }).click();
            await page.getByRole('button', { name: /Änderungen prüfen|Review changes/ }).click();
            const review = page.getByRole('main');
            await review.getByRole('button', { name: 'Diff', exact: true }).click();
            await expect(review.getByText('src/height.ts', { exact: false })).toBeVisible();

            await expect(review.getByText('+return `${value} m`;', { exact: true })).toBeVisible();
          }
          if (view.name === 'agents') {
            await page.screenshot({
              path: testInfo.outputPath('agents-overview-' + language + '-' + width + '.png'),
            });
            await page.goto('/agents#history');
            await page.locator('details').first().waitFor({ state: 'attached' });
            await expect(page.getByText('Alpha-Test-Runner', { exact: true })).toBeAttached();
            await page.evaluate(() => {
              for (const node of document.querySelectorAll('details')) node.open = true;
            });
            await expect(page.getByText('Alpha-Test-Runner', { exact: true })).toBeVisible();
            await expect(
              page.getByRole('listitem').filter({ hasText: /^synthetic-claude$/ }),
            ).toBeVisible();
            await page.goto('/agents');
            await expect(page.getByText('Alpha-Test-Runner', { exact: true })).toBeVisible();
          }
          await page.screenshot({
            path:
              process.env['RUNLANE_CAPTURE_ALPHA_MEDIA'] === '1'
                ? `docs/media/alpha/${language}/${view.name}-${width}.png`
                : testInfo.outputPath(`${view.name}-${language}-${width}.png`),
            fullPage: true,
          });
        });
      }
    }

    for (const width of [390, 1440] as const) {
      test(`${language} · ${width}px · demo`, async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
        await page.addInitScript(
          (locale) => localStorage.setItem('runlane.language', locale),
          language,
        );
        await page.setViewportSize({ width, height: 900 });
        await page.goto(demoView.path);
        await page.addStyleTag({
          content: '*,*::before,*::after{animation:none!important;transition:none!important}',
        });
        await page.evaluate(() => document.fonts.ready);
        await expect(page.getByText(/Simulation ·|SIMULATION ·/)).toBeVisible();
        await page.getByRole('button', { name: /Beispiel|Start example/ }).click();
        await page.getByRole('button', { name: /Rückfrage anzeigen|Show question/ }).click();
        await expect(page.getByText(/Welche Einheit|Which unit/)).toBeVisible();
        await page.screenshot({
          path:
            process.env['RUNLANE_CAPTURE_ALPHA_MEDIA'] === '1'
              ? `docs/media/alpha/${language}/demo-${width}.png`
              : testInfo.outputPath(`demo-${language}-${width}.png`),
          fullPage: true,
        });
      });
    }
  }
});
