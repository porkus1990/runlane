import { test, expect } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });
test('a project requirement needs confirmation and survives returning to the board', async ({
  page,
}) => {
  const slug = 'projektwissen';
  const create = await page.request.post('/api/projects', { data: { name: 'Wissensprobe', slug } });
  expect(create.ok(), await create.text()).toBe(true);
  await page.goto('/projects/' + slug);
  await page.getByRole('link', { name: 'Aufgabenplanung' }).first().click();
  await expect(page.getByRole('heading', { name: 'Aufgabenplanung', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Projektwissen' }).click();
  await page.getByRole('button', { name: 'Eintrag anlegen' }).click();
  await page.getByLabel('Titel', { exact: true }).fill('Designvorgabe');
  await page.locator('main form textarea').fill('Bei Nacharbeit denselben Referenzstand prüfen.');
  await page.getByLabel('Quelle oder Gesprächsausschnitt', { exact: true }).fill('Runlane.html');
  await page.getByLabel('Verbindlich', { exact: true }).check();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await page.getByRole('button', { name: 'Version bestätigen' }).click();
  await expect(page.getByText('Aktiv ist Version 2')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Designvorgabe' })).toBeVisible();
  await expect(page.getByText('Aktiv ist Version 2')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
