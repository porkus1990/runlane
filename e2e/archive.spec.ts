/** Archiving a card, finding it again and restoring it, with the mouse and with the keyboard. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const column = (page: Page) => page.locator('[data-column-id]').first();
const tile = (page: Page, title: string) =>
  page.getByTestId('board-columns').getByRole('listitem').filter({ hasText: title });
const archive = (page: Page) => page.getByRole('region', { name: 'Archiv', exact: true });

async function card(page: Page, title: string): Promise<string> {
  const board = await (await page.request.get('/api/projects/ablage/board')).json();
  const response = await page.request.post('/api/projects/ablage/cards', {
    data: { title, column_id: board.columns[0].id },
  });
  return (await response.json()).card.ref;
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: signedIn });
  const made = await context.request.post('/api/projects', {
    data: { slug: 'ablage', name: 'Ablage-Test' },
  });
  expect([201, 409]).toContain(made.status());
  await context.close();
});

test('archive, undo, find in the archive and restore with the mouse', async ({ page }) => {
  const ref = await card(page, 'Kuckucksuhr ölen');
  await page.goto('/projects/ablage');
  await tile(page, 'Kuckucksuhr ölen')
    .getByRole('button', { name: /Kuckucksuhr/ })
    .click();
  const drawer = page.getByRole('dialog', { name: ref });
  await drawer.getByText('Weitere Optionen').click();
  await drawer.getByRole('button', { name: 'Karte archivieren' }).click();
  await expect(drawer).toBeHidden();
  await expect(tile(page, 'Kuckucksuhr ölen')).toHaveCount(0);
  const toast = page.locator('#toast');
  await expect(toast).toContainText('Archiviert');
  await toast.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(column(page).getByText('Kuckucksuhr ölen')).toBeVisible();

  await page.request.patch(`/api/cards/${ref}`, { data: { archived: true } });
  await expect(tile(page, 'Kuckucksuhr ölen')).toHaveCount(0);
  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByLabel('Archivierte anzeigen').check();
  await expect(page.getByTestId('board-columns')).toHaveCount(0);
  await expect(archive(page).getByText('Kuckucksuhr ölen')).toBeVisible();
  await archive(page)
    .getByRole('button', { name: `${ref} wiederherstellen` })
    .click();
  await expect(archive(page).getByText('Keine archivierten Karten.')).toBeVisible();
  await page.getByLabel('Archivierte anzeigen').uncheck();
  await expect(column(page).getByText('Kuckucksuhr ölen')).toBeVisible();
});

test('the same with the keyboard only, and found by the global search', async ({ page }) => {
  const ref = await card(page, 'Pendel richten');
  await page.goto(`/projects/ablage/${ref}`);
  const drawer = page.getByRole('dialog', { name: ref });
  await drawer.getByText('Weitere Optionen').press('Enter');
  await drawer.getByRole('button', { name: 'Karte archivieren' }).press('Enter');
  await expect(drawer).toBeHidden();
  const undo = page.locator('#toast').getByRole('button', { name: 'Rückgängig' });
  await expect(undo).toBeFocused();

  await page.keyboard.press('Control+k');
  await page.getByRole('searchbox', { name: 'Globale Suche' }).fill('Pendel richten');
  const found = page.getByRole('region', { name: 'Archiv' });
  await expect(found.getByRole('link', { name: `Pendel richten · ${ref}` })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^Filter/ }).press('Enter');
  await page.getByLabel('Archivierte anzeigen').press('Space');
  await archive(page)
    .getByRole('button', { name: `${ref} wiederherstellen` })
    .press('Enter');
  await expect(archive(page).getByText('Pendel richten')).toHaveCount(0);
});

test('a viewer sees the archive without a way to restore', async ({ page }) => {
  const ref = await card(page, 'Nur ansehen');
  await page.request.patch(`/api/cards/${ref}`, { data: { archived: true } });
  await page.route('**/api/projects/ablage/board?*', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.permissions = { edit: false, manage: false, review: false, admin: false };
    await route.fulfill({ response, json });
  });
  await page.goto('/projects/ablage');
  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByLabel('Archivierte anzeigen').check();
  await expect(archive(page).getByText('Nur ansehen')).toBeVisible();
  await expect(archive(page).getByRole('button', { name: /wiederherstellen/ })).toHaveCount(0);
});
