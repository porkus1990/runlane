import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn, colorScheme: 'dark' });

test('project tools and account actions stay in the light workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const result = await page.request.post('/api/projects', {
    data: { name: 'Leseraum', slug: 'leseraum' },
  });
  expect(result.ok()).toBe(true);
  await page.goto('/board?project=leseraum');
  const account = page.getByRole('button', { name: /Mein Arbeitsbereich/ });
  await account.click();
  const menu = page.getByRole('dialog', { name: 'Mein Arbeitsbereich' });
  await menu.getByRole('link', { name: 'Projektboard · Leseraum' }).click();
  const main = page.getByRole('main');
  await expect(main).toHaveCSS('color-scheme', 'light');
  await main.getByRole('link', { name: 'Projektwissen' }).click();
  await expect(page).toHaveURL(/\/projects\/leseraum\/knowledge$/);
  await main.getByRole('link', { name: 'Aufgabenplanung' }).click();
  await expect(page).toHaveURL(/\/projects\/leseraum\/planning$/);
  await account.click();
  await menu.getByRole('button', { name: 'Neues Projekt' }).click();
  const form = page.getByRole('dialog', { name: 'Neues Projekt' });
  await expect(form).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(form).toHaveCSS('border-radius', '17px');
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
});

test('the mobile finder reaches secondary tools and settings deep links preserve the shell', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings#settings-runners');
  await expect(page.locator('#settings-runners > details')).toHaveJSProperty('open', true);
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Suchen' });
  await search.getByRole('searchbox').fill('Systemdiagnose');
  await search.getByRole('link', { name: 'Systemdiagnose' }).click();
  await expect(page).toHaveURL(/\/system$/);
  await expect(page.getByRole('heading', { name: 'Systemdiagnose', exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toHaveCSS('color-scheme', 'light');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
