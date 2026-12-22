/**
 * AP 3.2: install, confirm and use a plugin's UI. The template is installed as a local folder.
 */
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

const template = fileURLToPath(new URL('../plugins/_template', import.meta.url));

test.use({ storageState: signedIn });

test('a plugin is enabled after confirming and shows its page in a sandbox', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/settings');
  await page.locator('#settings-plugins summary').first().click();

  await page.getByLabel('Ort', { exact: true }).fill(template);
  // Built-in plugins have their own install buttons further up.
  await page
    .locator('form', { has: page.getByLabel('Ort', { exact: true }) })
    .getByRole('button', { name: 'Installieren' })
    .click();
  const entry = page.getByRole('listitem').filter({ hasText: 'Vorlage' });
  await entry.getByRole('button', { name: 'Rechte prüfen' }).click();
  await expect(page.getByText('template.publish')).toBeVisible();
  await expect(page.getByText('wirkt nach außen (Freigabe)')).toBeVisible();
  const enable = entry.getByRole('button', { name: 'Aktivieren', exact: true });
  await expect(enable).toBeDisabled();
  await page.getByLabel('Ich habe die Angaben geprüft').check();
  await enable.click();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await entry.getByRole('link', { name: 'Seite öffnen' }).click();
  const frame = page.locator('iframe[title="Vorlage"]');
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(
    page.frameLocator('iframe[title="Vorlage"]').getByText('Hallo aus dem Plugin template.'),
  ).toBeVisible();
});
