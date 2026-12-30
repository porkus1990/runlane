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
  // The button sits in the footer of the card, on every tab.
  await panel.getByRole('tab', { name: /Übersicht/ }).click();
  const merge = page.getByRole('dialog', { name: 'PR #42 auf GitHub mergen?' });
  const act = (name: string) => merge.getByRole('button', { name, exact: true });
  await button('Mergen').click();
  await expect(act('Erneut prüfen')).toBeVisible();
  await expect(act('Jetzt mergen')).toHaveCount(0);
  checks = 'not_run';
  await act('Erneut prüfen').click();
  await expect(act('Ungeprüft mergen')).toBeVisible();
  await act('Abbrechen').click();
  checks = 'success';
  await button('Mergen').click();
  await expect(act('Jetzt mergen')).toBeVisible();
  await act('Abbrechen').click();
  expect(submitted).toBe(0);
  await button('Mergen').click();
  await merge.getByLabel('Merge-Methode').selectOption('squash');
  await expect(merge.getByText(/octo\/demo/)).toBeVisible();
  expect(await merge.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await act('Jetzt mergen').click();
  await expect(merge).toHaveCount(0);
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  await expect(panel.getByRole('link', { name: /PR #42 .*gemergt/ })).toBeVisible();
  await expect(button('Mergen')).toHaveCount(0);
  expect(submitted).toBe(1);
});

test('the board offers the merge on the card itself', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const made = await page.request.post('/api/projects', {
    data: { name: 'Merge Board', slug: 'merge-board' },
  });
  const { columns } = await made.json();
  for (const title of ['Mit Pull Request', 'Ohne Pull Request'])
    await page.request.post('/api/projects/merge-board/cards', {
      data: { title, column_id: columns[4].id },
    });
  const url = 'https://github.com/octo/demo/pull/7';
  await page.route('**/api/projects/merge-board/board*', async (route) => {
    const response = await route.fetch();
    const board = await response.json();
    for (const card of board.cards)
      if (card.title === 'Mit Pull Request')
        card.pr = { number: 7, url, state: 'open', checks: 'not_run' };
    await route.fulfill({ response, json: board });
  });
  await page.route('**/pull-request/merge', (route) =>
    route.fulfill({
      json: {
        url,
        base: 'main',
        sha: 'abcd1234',
        checks: 'not_run',
        title: 'Mit Pull Request',
        head: 'runlane/x',
        missing: 'Zugang zur Konsole',
      },
    }),
  );
  await page.goto('/projects/merge-board');
  const button = page.getByRole('button', { name: 'Mergen', exact: true });
  await expect(button).toHaveCount(1);
  const shots = process.env.NEXT_STEP_SHOTS;
  if (shots) await page.screenshot({ path: `${shots}/merge-board.png` });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'PR #7 auf GitHub mergen?' });
  await expect(dialog.getByText('Laut Agent noch offen: Zugang zur Konsole')).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/merge-dialog.png` });
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  // The button does not open the card.
  await expect(page.locator('dialog.tk-drawer')).toHaveCount(0);
});
