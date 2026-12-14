/** AP 6.7: repository and commands of a project are set in the web app. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });

test('link a repository and set the test command', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const created = await page.request.post('/api/projects', {
    data: { slug: 'einstellen', name: 'Einstellen' },
  });
  expect(created.ok()).toBe(true);
  await page.goto('/projects/einstellen');
  await page.getByRole('button', { name: 'Projektoptionen' }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Projekt-Einstellungen' });

  await dialog.getByLabel('Anbieter').selectOption('local');
  await dialog.getByLabel('Name', { exact: true }).fill('demo');
  await dialog.getByLabel('Ordner auf dem Runner').fill(createRepo('project-settings'));
  await dialog.getByRole('button', { name: 'Repository verknüpfen' }).click();
  await expect(dialog.getByText('Lokaler Ordner, Haupt-Repository')).toBeVisible();

  await dialog.getByLabel('Tests nach dem Lauf').fill('pnpm test');
  await dialog.getByRole('button', { name: 'Befehle speichern' }).click();
  await expect(dialog.getByText('Gespeichert.')).toBeVisible();
  await page.screenshot({ path: 'test-results/project-settings.png' });

  await page.reload();
  await page.getByRole('button', { name: 'Projektoptionen' }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).last().click();
  await expect(page.getByLabel('Tests nach dem Lauf')).toHaveValue('pnpm test');
});
