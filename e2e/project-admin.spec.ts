/** Renaming, archiving, restoring and deleting a project in the web app. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const openSettings = async (page: Page, slug: string) => {
  // The project options sit behind one menu on a phone.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/projects/' + slug);
  await page.getByRole('button', { name: 'Projektoptionen' }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).last().click();
  return page.getByRole('dialog', { name: 'Projekt-Einstellungen' });
};

test('rename, archive, restore and delete a project', async ({ page, context }) => {
  const created = await page.request.post('/api/projects', {
    data: { slug: 'umzug', name: 'Umzug' },
  });
  expect(created.ok()).toBe(true);

  const other = await context.newPage();
  await other.goto('/');
  await expect(other.getByRole('heading', { name: 'Umzug', exact: true })).toBeVisible();

  const dialog = await openSettings(page, 'umzug');
  await dialog.getByLabel('Projektname').fill('Umzug neu');
  await dialog.getByLabel('Regeln für Agenten').fill('Nur kleine Schritte.');
  await dialog.getByRole('button', { name: 'Allgemeines speichern' }).click();
  await expect(dialog.getByText('Gespeichert.')).toBeVisible();
  // The second tab follows without a reload.
  await expect(other.getByRole('heading', { name: 'Umzug neu', exact: true })).toBeVisible();

  await dialog.getByRole('button', { name: 'Projekt archivieren' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Umzug neu', exact: true })).toHaveCount(0);
  await page.getByText(/Archivierte Projekte/).click();
  await page.getByRole('button', { name: 'Umzug neu wiederherstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Umzug neu', exact: true })).toBeVisible();

  const again = await openSettings(page, 'umzug');
  await again.getByRole('button', { name: 'Projekt löschen' }).click();
  const confirm = page.getByRole('alertdialog');
  const final = confirm.getByRole('button', { name: 'Endgültig löschen' });
  await confirm.getByLabel(/Kürzel/).fill('umzu');
  await expect(final).toBeDisabled();
  await confirm.getByLabel(/Kürzel/).fill('umzug');
  await final.click();
  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get('/api/projects/umzug')).status()).toBe(404);
});
