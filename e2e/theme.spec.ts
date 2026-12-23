/** Dark theme: follows the system, a choice survives a reload, and the first paint is not light. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn, colorScheme: 'dark' });

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset['theme']);
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const DARK = 'rgb(23, 22, 20)';
const LIGHT = 'rgb(252, 252, 250)';

test('system, then a choice of this browser', async ({ page }) => {
  await page.goto('/settings');
  const select = page.locator('#settings-appearance').getByLabel('Farbschema');
  await expect(select).toHaveValue('system');
  expect(await theme(page)).toBe('dark');
  await expect.poll(() => background(page)).toBe(DARK);

  // The system changes while the page is open.
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => theme(page)).toBe('light');
  await page.emulateMedia({ colorScheme: 'dark' });

  await select.selectOption('light');
  await expect.poll(() => background(page)).toBe(LIGHT);
  await page.reload();
  await expect(select).toHaveValue('light');
  expect(await theme(page)).toBe('light');

  await select.selectOption('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(select).toHaveValue('dark');
  expect(await theme(page)).toBe('dark');
});

test('the first paint is dark, without the app and under the policy', async ({ page }) => {
  const blocked: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) blocked.push(message.text());
  });
  // Only the document, its stylesheets and theme.js: what is on screen before the app runs.
  await page.route('**/assets/*.js', (route) => route.abort());
  await page.goto('/', { waitUntil: 'load' });
  expect(await theme(page)).toBe('dark');
  expect(await background(page)).toBe(DARK);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#171614');
  expect(blocked).toEqual([]);
});
