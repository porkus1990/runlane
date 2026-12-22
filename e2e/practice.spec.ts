import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ locale: 'de-DE' });
test('practice is interactive without a login, server data or external services', async ({
  page,
  baseURL,
}) => {
  const unexpected: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || url.origin !== new URL(baseURL!).origin)
      unexpected.push(url.pathname);
  });
  const doc = await page.goto('/practice/');
  expect(doc?.status()).toBe(200);
  expect(doc?.headers()['cache-control']).not.toContain('immutable');
  await expect(page).toHaveTitle(/Simulation/);
  const asset = await page.locator('script[type="module"]').first().getAttribute('src');
  expect((await page.request.get(asset!)).headers()['cache-control']).toContain('immutable');
  await expect(page.getByText('Leere Suche erklären', { exact: true })).toBeVisible();
  await page.locator('aside a[href="/practice/agents"]').click();
  const pause = page.getByRole('button', { name: 'Neue Läufe pausieren' });
  await pause.click();
  await expect(page.getByRole('button', { name: 'Neue Läufe zulassen' })).toBeVisible();
  await page.reload();
  await expect(pause).toBeVisible();
  await page.locator('aside a[href="/practice/integrations"]').click();
  const github = page
    .locator('.product')
    .filter({ has: page.getByRole('heading', { name: 'GitHub', exact: true }) });
  await github.getByRole('button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Demo-Verbindung trennen' }).click();
  await expect(github.getByRole('button', { name: /Verbinden$/ })).toBeVisible();
  expect(unexpected).toEqual([]);
});

test('mobile search clicks reach the field and the selected task', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/practice/');
  await page.locator('header button.search').click();
  const search = page.getByRole('searchbox');
  await search.click();
  await expect(search).toBeFocused();
  await page.keyboard.type('Rad');
  await page
    .getByRole('dialog')
    .getByRole('link', { name: /RAD-42/ })
    .click();
  await expect(page).toHaveURL(/\/practice\/tasks\/radatlas\/RAD-42/);
  await expect(page.getByRole('button', { name: 'Ergebnis abnehmen' })).toBeVisible();
});

test.describe('overview resource hints', () => {
  test.use({ storageState: signedIn });
  test('only the signed-in overview preloads API reads and the browser shares them', async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on('request', (req) => requests.push(new URL(req.url()).pathname));
    const home = await page.goto('/');
    await expect(page.locator('.sectiontitle a[href="/board"]')).toBeVisible();
    await expect(
      page.locator('main .grid .panel .row, main .grid .panel .empty').first(),
    ).toBeVisible();
    for (const url of ['/api/auth/me', '/api/workspace', '/api/projects']) {
      expect(home?.headers().link).toContain(url);
      expect(requests.filter((path) => path === url)).toHaveLength(1);
    }
    const sample = await page.goto('/practice/');
    expect(sample?.headers().link).toBeUndefined();
    await expect(page.getByText('Leere Suche erklären', { exact: true })).toBeVisible();
  });
});
