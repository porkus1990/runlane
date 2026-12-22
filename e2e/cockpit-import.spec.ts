/** AP 6.6: enable the plugin, preview invented cockpit boards and take them over. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const board = {
  title: 'Vogelhaus',
  columns: [{ id: 'a', title: 'Technik' }],
  cards: [
    { id: 'v-1', column: 'a', title: 'Dach abdichten', wer: 'Claude', evidence: 'e', source: 's' },
    { id: 'v-2', column: 'a', title: 'Holz kaufen', wer: 'Alex', evidence: 'e', source: 's' },
  ],
};

test('cockpit boards are previewed and imported once', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/settings');
  await page.locator('#settings-plugins summary').first().click();
  const entry = page.getByRole('listitem').filter({ hasText: 'Personal Cockpit' });
  await entry.getByRole('button', { name: 'Installieren' }).click();
  await entry.getByRole('button', { name: 'Rechte prüfen' }).click();
  await page.getByLabel('Ich habe die Angaben geprüft').check();
  await entry.getByRole('button', { name: 'Aktivieren', exact: true }).click();

  await page.locator('#settings-cockpit-import summary').first().click();
  const file = {
    name: 'vogelhaus.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(board)),
  };
  await page.getByLabel('Board-Dateien (JSON)').setInputFiles(file);
  await expect(page.getByText('neues Projekt · 2 neu, 0 schon vorhanden')).toBeVisible();
  await page.getByText('Karten zeigen').click();
  await page.screenshot({ path: 'test-results/cockpit-import.png', fullPage: true });
  await page.getByRole('button', { name: '2 Karten übernehmen' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 Karten übernommen' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByLabel('Board-Dateien (JSON)').setInputFiles([]);
  await page.getByLabel('Board-Dateien (JSON)').setInputFiles(file);
  await expect(page.getByText('vorhandenes Projekt · 0 neu, 2 schon vorhanden')).toBeVisible();
});
