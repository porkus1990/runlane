import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('GitHub merge requires confirmation and disappears after success', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const project = await page.request.post('/api/projects', {
    data: { name: 'Merge', slug: 'merge' },
  });
  const { columns } = await project.json();
  const result = await page.request.post('/api/projects/merge/cards', {
    data: { title: 'Farben anpassen', column_id: columns[4].id },
  });
  const { card } = await result.json();
  const url = 'https://github.com/octo/demo/pull/42';
  let submitted = 0;
  let checks = 'pending';
  await page.route('**/api/cards/MERGE-1', async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    detail.card.pr = { number: 42, url, state: submitted ? 'merged' : 'open', checks: 'success' };
    await route.fulfill({ response, json: detail });
  });
  await page.route(`**/api/cards/${card.id}/pull-request/merge`, async (route) => {
    const info = { url, base: 'main', sha: 'abcd1234', checks };
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { ...info, title: 'Farben anpassen', head: 'farben' } });
    expect(route.request().postDataJSON()).toEqual({ ...info, method: 'squash' });
    submitted++;
    await route.fulfill({ status: 204 });
  });
  await page.goto('/projects/merge/MERGE-1');
  const panel = page.locator('dialog.tk-drawer');
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const comments: string[] = [];
  await page.route(`**/api/cards/${card.id}/pull-request/review`, async (r) => {
    if (r.request().method() === 'POST') {
      comments.push(r.request().postDataJSON().body);
      return r.fulfill({ status: 204 });
    }
    return r.fulfill({
      json: {
        url,
        sha: 'abcd1234',
        checks: 'success',
        base: 'main',
        files: [{ filename: 'app.ts', patch: '+button', additions: 1, deletions: 0 }],
      },
    });
  });
  await button('Änderungen prüfen').click();
  const review = page.getByRole('main');
  const report = review.getByRole('heading', { name: 'Prüfbericht' });
  await expect(report).toBeVisible();
  await expect(review.getByText(/abcd123/)).toBeVisible();
  await expect(review.getByText(/1 Datei/)).toBeVisible();
  await review.getByRole('button', { name: 'Diff', exact: true }).click();
  await expect(review.getByText('app.ts', { exact: true })).toBeVisible();
  await expect(review.getByText('+button')).toBeVisible();
  await review.getByRole('button', { name: 'Werkzeuge für PR #42' }).click();
  const tools = page.getByRole('dialog', { name: 'Werkzeuge für PR #42' });
  await tools.locator('summary').filter({ hasText: 'Kommentar zum Pull Request' }).click();
  await tools.getByRole('textbox', { name: 'Kommentar zum Pull Request' }).fill('Passt so');
  await tools.getByRole('button', { name: 'Auf GitHub kommentieren' }).click();
  await expect(tools.getByText('Kommentar veröffentlicht.')).toBeVisible();
  expect(comments).toEqual(['Passt so']);
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(report).toHaveCount(0);
  await expect(button('Änderungen prüfen')).toBeFocused();
  await button('Mergen').click();
  await expect(button('Erneut prüfen')).toBeVisible();
  await expect(button('Jetzt mergen')).toHaveCount(0);
  checks = 'success';
  await button('Erneut prüfen').click();
  await expect(button('Jetzt mergen')).toBeVisible();
  await button('Abbrechen').click();
  expect(submitted).toBe(0);
  await button('Mergen').click();
  await panel.getByLabel('Merge-Methode').selectOption('squash');
  await expect(panel.getByText(/octo\/demo/)).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await button('Jetzt mergen').click();
  await expect(panel.getByRole('link', { name: /PR #42 .*gemergt/ })).toBeVisible();
  await expect(button('Mergen')).toHaveCount(0);
  expect(submitted).toBe(1);
});
