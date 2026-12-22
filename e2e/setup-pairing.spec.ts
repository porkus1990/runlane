import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('inspect the device, choose its project and approve without exposing a token', async ({
  page,
}) => {
  const makeProject = (slug: string, name: string) =>
    page.request.post('/api/projects', { data: { slug, name } });
  const first = await makeProject('pair-one', 'Kopplung Eins');
  const second = await makeProject('pair-two', 'Kopplung Zwei');
  expect(first.ok() && second.ok()).toBeTruthy();
  const { project } = await second.json();
  const requests: unknown[] = [];
  await page.route('**/api/runners/package', (route) =>
    route.fulfill({
      json: {
        available: true,
        version: '1.2.3',
        url: '/api/runners/download',
      },
    }),
  );
  await page.route('**/api/runners/pairing/inspect', (route) =>
    route.fulfill({
      json: {
        name: 'Laptop im Büro',
        version: '1.2.3',
        expires_at: new Date(Date.now() + 300_000).toISOString(),
      },
    }),
  );
  await page.route('**/api/runners/pairing/approve', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/settings');
  await page.locator('#settings-runners summary').first().click();
  await expect(page.getByRole('link', { name: 'Runner 1.2.3 herunterladen' })).toBeVisible();
  await expect(
    page.getByText('node werkbank-runner.mjs runner install', { exact: false }),
  ).toBeVisible();
  await page.getByRole('textbox', { name: 'Gerätecode', exact: true }).fill('ABCD-EFGH');
  await page.getByRole('button', { name: 'Gerätecode prüfen' }).press('Enter');
  await expect(page.getByText('Gerät Laptop im Büro · Runner 1.2.3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gerät koppeln' })).toBeDisabled();
  await page
    .getByRole('combobox', { name: 'Projektzugriff' })
    .selectOption({ label: 'Kopplung Zwei' });
  await page.getByRole('button', { name: 'Mit Kopplung Zwei koppeln' }).click();
  await expect(page.getByText(/Gerät bestätigt/)).toBeVisible();
  expect(requests).toEqual([{ code: 'ABCD-EFGH', project_id: project.id }]);
  expect(page.url()).not.toContain('ABCD-EFGH');
  await expect(page.getByText(/WERKBANK_RUNNER_TOKEN=/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
