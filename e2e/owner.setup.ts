/** Shared setup: the first start of the server creates the owner (AP 0.5). */
import { expect, test as setup } from '@playwright/test';
import { owner, signedIn } from './support/owner.ts';

setup('first start: create the owner and see the empty start page', async ({ page }) => {
  await page.goto('/setup#token=e2e-setup-token-not-secret');
  await page.getByLabel('Name').fill(owner.name);
  await page.getByLabel('E-Mail').fill(owner.email);
  await page.getByLabel('Passwort').fill(owner.password);
  await page.getByRole('button', { name: 'Konto anlegen' }).click();

  // The setup assistant opens; it can be left at once.
  await expect(page.getByRole('heading', { name: 'Einrichtung', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Einrichtung beenden' }).click();
  await expect(page.getByRole('heading', { name: 'Projekte', exact: true })).toBeVisible();
  await expect(page.getByText('Noch keine Projekte')).toBeVisible();
  await page.context().storageState({ path: signedIn });
});
