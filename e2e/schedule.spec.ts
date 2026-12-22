/** AP 4.1: a sentence becomes a schedule after confirmation; the catch-up setting. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('schedule a card in words and confirm it', async ({ page }) => {
  await page.goto('/');
  const project = await page.request.post('/api/projects', {
    data: { slug: 'zeitplan', name: 'Zeitplan' },
  });
  const { columns } = await project.json();
  await page.request.post('/api/projects/zeitplan/cards', {
    data: { column_id: columns[0].id, title: 'Wochenbericht' },
  });

  await page.goto('/projects/zeitplan/ZEITPLAN-1');
  const panel = page.locator('dialog.tk-drawer');
  await panel.getByText('Weitere Optionen', { exact: true }).click();
  await panel
    .locator('summary')
    .filter({ hasText: /^Zeitplan$/ })
    .click();
  await panel.getByLabel('Ausführen').selectOption('text');
  await panel.getByLabel('Wann soll die Karte laufen?').fill('jeden Montag um 8');
  await panel.getByRole('button', { name: 'Verstehen' }).click();
  const confirmation = panel.getByRole('group', { name: 'So verstanden' });
  await expect(confirmation).toContainText('jeden Montag um 08:00 Uhr');
  await expect(confirmation).toContainText('0 8 * * 1');
  await confirmation.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(panel.getByRole('group', { name: 'Gespeicherter Zeitplan' })).toContainText(
    'jeden Montag um 08:00 Uhr',
  );
  await expect(panel.getByLabel('Cron-Ausdruck')).toHaveValue('0 8 * * 1');
});

test('the catch-up setting is stored', async ({ page }) => {
  await page.goto('/settings');
  await page.locator('#settings-schedule summary').first().click();
  const box = page.getByLabel('Verpasste Termine einmal nachholen');
  await expect(box).toBeChecked();
  await box.uncheck();
  await expect
    .poll(async () => (await page.request.get('/api/schedule')).json())
    .toMatchObject({
      catch_up: false,
    });
  await page.reload();
  await page.locator('#settings-schedule summary').first().click();
  await expect(box).not.toBeChecked();
});
