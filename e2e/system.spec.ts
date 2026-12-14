import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });

test('diagnostics show the installed system and export only the previewed report', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/system');
  await expect(page.getByRole('heading', { name: 'Systemdiagnose' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Installation und Daten' })).toBeVisible();
  await page.getByRole('button', { name: 'Bericht anzeigen' }).click();
  const report = page.locator('pre');
  await expect(report).toContainText('"schema": 1');
  await expect(report).not.toContainText('"agents"');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Bericht herunterladen' }).click();
  expect((await download).suggestedFilename()).toBe('werkbank-diagnostics.json');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('local onboarding leads to a read-only setup check', async ({ page }) => {
  await page.goto('/welcome/choice');
  await page.getByRole('button', { name: 'Lokales Git-Repository' }).click();
  await expect(page).toHaveURL(/\/welcome\/runner$/);
  await page.getByRole('link', { name: /Erstes Projekt/ }).click();
  await expect(page.getByLabel('Repository-Pfad auf dem Runner')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Lokale Alpha Probe');
  await page.getByLabel('Repository-Pfad auf dem Runner').fill('/example/alpha-repo');
  await page.getByRole('button', { name: 'Projekt anlegen' }).click();
  await expect(page.getByRole('heading', { name: 'Einrichtung prüfen' })).toBeVisible();
  await expect(page.getByText('Repository verknüpft')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Repository verknüpft')).toBeVisible();
  await page.getByRole('button', { name: 'Einrichtung prüfen' }).click();
  await expect(page.getByText('Der Pfad wurde gespeichert.', { exact: false })).toBeVisible();
});
