/** A start that cannot work says why: wrong folder on saving and on the card, daily limit. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const post = async (page: Page, path: string, data: object) => {
  const response = await page.request.post(`/api${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
};

test('a missing repository folder and a used-up day are named', async ({ page }) => {
  const { columns } = await post(page, '/projects', { slug: 'ordner', name: 'Ordner' });
  // The project options sit behind one menu on a phone.
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/projects/ordner');
  await page.getByRole('button', { name: 'Projektoptionen' }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Projekt-Einstellungen' });
  await dialog.getByLabel('Anbieter').selectOption('local');
  await dialog.getByLabel('Name', { exact: true }).fill('weg');
  await dialog.getByLabel('Ordner auf dem Runner').fill('/srv/beispiel/gibt-es-nicht');
  await dialog.getByRole('button', { name: 'Repository verknüpfen' }).click();
  await expect(dialog.getByText('Ordner auf diesem Rechner nicht gefunden.')).toBeVisible();
  await expect(dialog.getByText('Noch kein Repository verknüpft.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Trotzdem speichern' }).click();
  await expect(dialog.getByText('Lokaler Ordner, Haupt-Repository')).toBeVisible();

  const { card } = await post(page, '/projects/ordner/cards', {
    column_id: columns[1].id,
    title: 'Anmeldung prüfen',
    body: 'Bitte prüfen.',
    agent_config: { executor: 'fake' },
  });
  const runs = async () => (await page.request.get(`/api/cards/${card.id}/runs`)).json();
  await post(page, `/cards/${card.id}/runs`, {});
  await expect.poll(async () => (await runs()).runs.at(-1).status).toBe('failed');
  expect((await runs()).runs).toHaveLength(1);
  await page.goto('/tasks/ordner/ORDNER-1');
  await expect(
    page.getByText('Nicht gestartet: Der Repository-Ordner wurde nicht gefunden.'),
  ).toBeVisible();

  for (let i = 0; i < 2; i++) {
    await post(page, `/cards/${card.id}/runs`, {});
    await expect.poll(async () => (await runs()).runs.at(-1).status).toBe('failed');
  }
  await page.reload();
  await expect(page.getByText('Heute schon 3 von 3 Läufen.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Laufgrenze ändern' })).toBeVisible();
  await expect(page.getByText('Ergänze die fehlenden Angaben')).toHaveCount(0);
});
