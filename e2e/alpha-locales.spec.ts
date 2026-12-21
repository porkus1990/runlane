import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import {
  alphaLanguages,
  alphaThemes,
  alphaViewports,
  createAlphaProject,
  expectAlphaLayout,
} from './support/alpha-fixtures.ts';

test.use({ storageState: signedIn });
test('DE/EN browser matrix across core alpha routes', async ({ page }) => {
  // This matrix visits 96 pages, including full reloads for each theme and locale.
  test.setTimeout(180_000);
  const cardKey = await createAlphaProject(page);
  // Reuse a real snapshot to keep repeated layout checks within the diagnostics rate limit.
  const diagnosticsResponse = await page.request.get('/api/diagnostics');
  expect(diagnosticsResponse.ok()).toBe(true);
  const diagnostics = await diagnosticsResponse.json();
  await page.route('**/api/diagnostics', (route) => route.fulfill({ json: diagnostics }));
  const routes = [
    '/',
    '/projects/alpha-matrix',
    `/projects/alpha-matrix/${cardKey}`,
    '/agents',
    '/system',
    '/demo',
  ];
  await page.goto('/');
  for (const language of alphaLanguages) {
    await page.evaluate((value) => localStorage.setItem('werkbank.language', value), language);
    for (const theme of alphaThemes) {
      for (const width of alphaViewports) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (const route of routes) {
          await page.goto(route);
          await expect(page.locator('body')).toBeVisible();
          if (route.endsWith(cardKey)) {
            await expect(
              page
                .getByRole('dialog', { name: cardKey })
                .getByRole('textbox', { name: /^(Titel|Title)$/ }),
            ).toHaveValue('Höhe formatieren');
          }
          if (route === '/system') {
            await expect(
              page.getByRole('heading', { name: /Installation und Daten|Installation and data/ }),
            ).toBeVisible();
          }
          await expectAlphaLayout(page, language);
        }
      }
    }
  }
});

test('core routes keep long content usable with enlarged text and reduced motion', async ({
  page,
}) => {
  // 24 full page loads with large type across two locales and widths.
  test.setTimeout(90000);
  const title =
    'Höhenprofile für mehrere Routen vergleichen und fehlerhafte Höhenwerte nachvollziehen';
  const diagnosticsResponse = await page.request.get('/api/diagnostics');
  expect(diagnosticsResponse.ok()).toBe(true);
  const diagnostics = await diagnosticsResponse.json();
  await page.route('**/api/diagnostics', (route) => route.fulfill({ json: diagnostics }));
  const project = await page.request.post('/api/projects', {
    data: { name: title, slug: 'alpha-large-type' },
  });
  expect(project.ok()).toBe(true);
  const { columns } = await project.json();
  const created = await page.request.post('/api/projects/alpha-large-type/cards', {
    data: { column_id: columns[0].id, title, body: title.repeat(3) },
  });
  expect(created.ok()).toBe(true);
  const { card } = await created.json();
  const board = '/projects/alpha-large-type';
  await page.goto('/');
  for (const language of alphaLanguages) {
    await page.evaluate((value) => localStorage.setItem('werkbank.language', value), language);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
      for (const [route, heading] of [
        ['/', /^(Projekte|Projects)$/],
        [board, title],
        [`${board}/${card.ref}`, card.ref],
        ['/agents', /Agenten|Agents/],
        ['/system', /Installation und Daten|Installation and data/],
        ['/demo', /Runlane/],
      ] as const) {
        await page.goto(route);
        await page.addStyleTag({ content: 'html { font-size: 200%; }' });
        await expect(
          page.getByRole('heading', { name: heading, exact: true }).first(),
        ).toBeVisible();
        if (route.endsWith(card.ref)) {
          await expect(page.getByRole('textbox', { name: /^(Titel|Title)$/ })).toHaveValue(title);
        }
        await expect(page.locator('html')).toHaveCSS('font-size', '32px');
        await expectAlphaLayout(page, language);
      }
    }
  }
});

test('language selector changes the document language without reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page
    .getByRole('button', { name: /Mein Arbeitsbereich|Testbesitzer/ })
    .first()
    .click();
  const language = page.getByLabel('Sprache');
  await expect(language).toBeVisible();
  await language.selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
});
