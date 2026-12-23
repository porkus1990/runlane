import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });
test('overview, search, agent profiles and linked subtasks', async ({ page }) => {
  const { columns } = await (
    await page.request.post('/api/projects', {
      data: {
        slug: 'radatlas',
        name: 'Radatlas',
        description: 'Routen planen und mit Freunden teilen',
      },
    })
  ).json();
  for (const [index, title] of [
    [3, 'Standortzugriff erklären'],
    [4, 'Touren mit Freunden teilen'],
    [0, 'Höhenprofil verbessern'],
  ] as const) {
    expect(
      (
        await page.request.post('/api/projects/radatlas/cards', {
          data: {
            title,
            column_id: columns[index].id,
            body: '- [ ] Daten laden\n- [ ] Höhenprofil zeichnen',
          },
        })
      ).ok(),
    ).toBe(true);
  }
  await page.goto('/');
  // RADATLAS-1 only sits in the waiting column: listed separately, collapsed.
  await expect(page.getByRole('link', { name: /RADATLAS-2/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /RADATLAS-1/ })).toBeHidden();
  await page.getByRole('button', { name: /Braucht dich.*filtern/ }).click();
  await expect(page.getByRole('link', { name: /RADATLAS-2/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Braucht dich.*filtern/ }).click();
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/overview-' + width + '.png' });
  }
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Favorit umschalten Radatlas/ }).click();
  await dialog.getByRole('searchbox').fill('Höhenprofil verbessern');
  await dialog.getByRole('link', { name: /RADATLAS-3/ }).click();
  await page.getByRole('link', { name: 'RADATLAS-3', exact: true }).click();
  const editor = page.getByRole('main');
  await editor.getByText('Weitere Optionen', { exact: true }).click();
  await editor.getByText('Agent-Einstellungen').click();
  await editor.getByLabel('Agentenprofil').selectOption('tester');
  await expect(editor.getByLabel('Agentenprofil')).toHaveValue('tester');
  await editor.getByText('In Teilaufgaben zerlegen').click();
  await editor.getByText('Vorschlag aus Checklisten erstellen').click();
  await editor.getByRole('button', { name: 'Karten anlegen (2)' }).click();
  await expect(editor.getByText('RADATLAS-5 · Höhenprofil zeichnen')).toBeVisible();
  const { dependencies } = await (await page.request.get('/api/cards/RADATLAS-5')).json();
  expect(dependencies[0].ref).toBe('RADATLAS-4');
  await page.keyboard.press('Escape');
  await expect(page.locator('details.waiting-list')).toBeVisible();
  await page.goto('/projects/radatlas');
  await page.getByRole('button', { name: /RADATLAS-3 · Schnellaktionen/ }).click();
  await expect(dialog.getByLabel('Spalte')).toBeVisible();
  await page.goto('/agents');
  await expect(page.getByRole('heading', { name: 'Agenten', exact: true })).toBeVisible();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'test-results/agents-' + width + '.png' });
  }
});

test('new task from the overview opens the card in a column without automation', async ({
  page,
}) => {
  await page.request.post('/api/projects', { data: { name: 'Notizen', slug: 'notizen' } });
  await page.goto('/');
  await page.getByRole('button', { name: '+ Neue Aufgabe' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Projekt', { exact: true }).selectOption('notizen');
  await dialog.getByLabel('Titel', { exact: true }).fill('Zwei Angebote vergleichen');
  await dialog.getByLabel('Beschreibung').fill('Preis und Laufzeit gegenüberstellen');
  await dialog.getByRole('button', { name: 'Als Entwurf anlegen' }).click();
  await expect(page).toHaveURL(/board\?project=notizen/);
  await page.getByRole('link', { name: /NOTIZEN-1/ }).click();
  await expect(page.getByText('Preis und Laufzeit gegenüberstellen')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'NOTIZEN-1' })).toBeVisible();
  await page.getByRole('dialog').getByLabel('Typ', { exact: true }).selectOption('research');
  await expect(page.getByRole('dialog').getByLabel('Typ', { exact: true })).toHaveValue('research');
});
