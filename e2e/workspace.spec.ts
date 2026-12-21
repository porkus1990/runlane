import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });

async function capture(page: Page, view: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  const modal = page.locator('dialog[open]').last();
  if (await modal.count())
    expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await page.screenshot({
    path: 'test-results/workspace-' + view + '-' + page.viewportSize()!.width + '.png',
  });
}

test('a blocked start survives reload, leads to the right card and can be fixed', async ({
  page,
}) => {
  test.setTimeout(75_000);
  const add = async (url: string, data: object) => {
    const response = await page.request.post('/api/' + url, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await add('projects', {
    slug: 'wege',
    name: 'Wegweiser',
    description: 'Routen und Höhenprofile für die nächste Tour',
  });
  await add('projects/wege/cards', {
    title: 'Farbkontrast der Karte prüfen',
    column_id: columns[0].id,
  });
  const review = await add('projects/wege/cards', {
    title: 'Höhenprofil mit Einheit anzeigen',
    column_id: columns[4].id,
    body: 'Beschrifte alle Höhenangaben in Metern.',
    acceptance: 'Die Einheit steht auch bei einer Höhe von 0 m.',
  });
  const second = await add('projects', {
    slug: 'portal',
    name: 'Kundenportal',
    description: 'Suche und Navigation für die Web-App',
  });
  await add('projects/portal/cards', {
    title: 'Passwort zurücksetzen',
    column_id: second.columns[5].id,
  });
  await add('projects/portal/cards', {
    title: 'Texte für die Startseite abstimmen',
    column_id: second.columns[3].id,
  });
  const { card } = await add('projects/portal/cards', {
    title: 'Leere Suchergebnisse erklären',
    column_id: second.columns[0].id,
  });
  await add('cards/' + card.id + '/move', { column_id: second.columns[2].id });
  const url = 'https://github.com/example/wege/pull/42';
  await page.route('**/api/cards/WEGE-2', async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    detail.card.pr = { number: 42, url, state: 'open', checks: 'success' };
    await route.fulfill({ response, json: detail });
  });
  await page.route('**/api/cards/' + review.card.id + '/pull-request/review', (route) =>
    route.fulfill({
      json: {
        url,
        base: 'main',
        sha: 'abcd1234',
        checks: 'success',
        files: [
          {
            filename: 'src/elevation.ts',
            additions: 1,
            deletions: 1,
            patch:
              '@@ -1,3 +1,3 @@\n export function elevation(value: number) {\n-  return String(value)\n+  return value + " m"\n }',
          },
        ],
      },
    }),
  );
  const entry = page.getByRole('link', { name: /Nicht gestartet.*PORTAL-3/ });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(entry).toContainText('Beschreibung, Repository und Runner fehlen');
    await capture(page, 'home');
    await page.goto('/board');
    const board = page.getByRole('main');
    await expect(
      board.getByRole('link', { name: /PORTAL-3/ }).getByText('Nicht gestartet', { exact: true }),
    ).toBeVisible();
    await capture(page, 'board');
    await board.getByLabel('Projekt', { exact: true }).selectOption({ label: 'Wegweiser' });
    await expect(board.getByText('PORTAL-3')).toHaveCount(0);
    await board.getByRole('link', { name: /WEGE-2/ }).click();
    const pr = page.getByRole('main');
    await expect(pr.getByRole('heading', { name: 'Prüfbericht' })).toBeVisible();
    await expect(pr.getByRole('button', { name: 'Nachher' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await pr.getByRole('button', { name: 'Vorher' }).click();
    await expect(pr.locator('.diff')).toContainText('String(value)');
    await expect(pr.locator('.diff')).not.toContainText('" m"');
    await pr.getByRole('button', { name: 'Nachher' }).click();
    await expect(pr.locator('.diff')).toContainText('" m"');
    await expect(pr.locator('.diff')).not.toContainText('String(value)');
    await pr.getByRole('button', { name: 'Diff', exact: true }).click();
    await expect(pr.locator('.diff')).toContainText('String(value)');
    await capture(page, 'review');
    await pr.getByText('Screenshots vergleichen').click();
    const file = {
      name: 'test.png',
      mimeType: 'image/png',
      buffer: await pr.locator('.diff').screenshot(),
    };
    await pr.getByLabel('Vorher', { exact: true }).setInputFiles(file);
    await pr.getByLabel('Nachher', { exact: true }).setInputFiles(file);
    await expect(pr.getByRole('img')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/board\?project=wege/);
    await expect(page.getByRole('main').getByText('PORTAL-3')).toHaveCount(0);
    await page.goto('/inbox');
    await expect(entry).toBeVisible();
    await capture(page, 'inbox');
    await entry.click();
    const panel = page.getByRole('main');
    await expect(panel.getByRole('heading', { name: 'Start vorbereiten' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Lauf starten' })).toBeDisabled();
    await expect(panel.getByText('Nicht gestartet', { exact: true })).toBeVisible();
    await capture(page, 'check');
    await panel.getByRole('button', { name: 'Verbinden', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Repository verknüpfen' })).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', { name: 'Ergänzen', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Beschreibung', exact: true });
  await expect(field).toBeFocused();
  await field.fill('Zeige eine verständliche Meldung, wenn keine Ergebnisse vorliegen.');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ergänzen', exact: true })).toHaveCount(0);
  await page.goto('/inbox');
  await expect(entry).toContainText('Repository fehlt');
  await add('cards/' + card.id + '/move', { column_id: second.columns[0].id });
  await expect(entry).toHaveCount(0);
});

test('integrations use live providers, preserve unchecked status and open the correct setup', async ({
  page,
}) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/integrations');
    await expect(page.getByText('Linear', { exact: true })).toBeVisible();
    await expect(page.getByRole('article')).toHaveCount(9);
    for (const name of ['Linear', 'Sentry', 'n8n', 'Google Drive', 'Notion', 'Jira']) {
      await page.getByRole('button', { name: name + ' · Verbinden' }).click();
      const dlg = page.getByRole('dialog', { name, exact: true });
      await expect(dlg.locator('input[type=password]')).toBeVisible();
      await expect(dlg.getByRole('button', { name: 'Verbinden' })).toBeDisabled();
      await page.keyboard.press('Escape');
    }
    await capture(page, 'integrations');
    await page.getByRole('button', { name: /Gmail ·/ }).click();
    await expect(page.getByRole('dialog', { name: 'Google' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Code', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Gmail' })).toHaveCount(0);
    await expect(page.getByRole('article')).toHaveCount(4);
    await page.getByRole('button', { name: /GitHub ·/ }).click();
    await expect(page.getByRole('dialog').getByRole('combobox').first()).toHaveValue('github');
    await page.keyboard.press('Escape');
  }
  const result = await page.request.post('/api/connections', {
    data: {
      name: 'Ungeprüfter Zugang',
      type: 'linear',
      secret: 'synthetic-test-secret',
      config: {},
    },
  });
  expect(result.ok(), await result.text()).toBe(true);
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: 'Linear' })).toContainText(
    'Prüfung ausstehend',
  );
  await page.getByRole('button', { name: 'Verbunden', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Linear' })).toHaveCount(0);
});
