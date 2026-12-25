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
    await page.evaluate((value) => localStorage.setItem('runlane.language', value), language);
    for (const theme of alphaThemes) {
      for (const width of alphaViewports) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        for (const route of routes) {
          await page.goto(route);
          await expect(page.locator('body')).toBeVisible();
          if (route.endsWith(cardKey)) {
            await expect(
              page.getByRole('dialog').getByRole('textbox', { name: /^(Titel|Title)$/ }),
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
    await page.evaluate((value) => localStorage.setItem('runlane.language', value), language);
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

test('a card and its run show the texts of Runlane in the chosen language', async ({ page }) => {
  const post = async (url: string, data: object) => {
    const response = await page.request.post(`/api${url}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await post('/projects', {
    slug: 'alpha-words',
    name: 'Alpha Words',
    locale: 'en',
  });
  expect(columns.map((c: { name: string }) => c.name)).toContain('Waiting for you');
  const script = {
    steps: [{ message: 'Looking at the export.' }],
    outcome: {
      result: {
        summary: 'Half of the export works.',
        completed: false,
        missing: 'Access to the test data',
      },
    },
  };
  const { card } = await post('/projects/alpha-words/cards', {
    column_id: columns[1].id,
    title: 'Export the report',
    kind: 'action',
    body: `Export it.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });
  const { run } = await post(`/cards/${card.ref}/runs`, {});
  await expect
    .poll(async () => (await (await page.request.get(`/api/runs/${run.id}`)).json()).run.status)
    .toBe('failed');

  // What Runlane wrote on the card, and the reason on the run page.
  const texts = {
    en: {
      card: 'Run 1: Task not completed.',
      run: 'The agent reports that something is still missing.',
    },
    de: {
      card: 'Lauf 1: Aufgabe nicht erledigt.',
      run: 'Der Agent meldet, dass noch etwas fehlt.',
    },
  } as const;
  await page.goto('/');
  for (const language of ['en', 'de'] as const) {
    await page.evaluate((value) => localStorage.setItem('runlane.language', value), language);
    for (const [route, expected] of [
      [`/projects/alpha-words/${card.ref}`, texts[language].card],
      [`/runs/${run.id}`, texts[language].run],
    ] as const) {
      await page.goto(route);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.getByText(expected).first()).toBeVisible();
      // Yellow and with the open work instead of a red failure, on the card and on the run.
      const words =
        language === 'en'
          ? ['Not completed', 'Still missing']
          : ['Nicht abgeschlossen', 'Das fehlt noch'];
      await expect(page.getByText(words[0]!, { exact: true }).first()).toHaveClass(/text-warning/);
      if (route.startsWith('/projects/'))
        await page.getByRole('tab', { name: /^(Runs|Läufe)/ }).click();
      await expect(page.getByRole('region', { name: words[1]! })).toContainText(
        'Access to the test data',
      );
      await expect(page.getByText(/^(Failed|Fehlgeschlagen)$/)).toHaveCount(0);
      if (language === 'en') {
        await expect(page.getByText(texts.de.card)).toHaveCount(0);
        await expect(page.getByText(texts.de.run)).toHaveCount(0);
      }
    }
  }
});
