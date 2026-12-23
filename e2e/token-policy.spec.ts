/** HS-4: a global write token shows a clear warning and needs the owner's confirmation. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('a global write token needs a confirmation, a read token does not', async ({ page }) => {
  await page.goto('/settings#settings-runners');
  await page.getByText('Manueller Zugang und API-Token').click();
  await page.getByLabel('Projektzugriff', { exact: true }).selectOption({ label: 'Alle Projekte' });
  const kind = page.getByRole('combobox', { name: 'Berechtigung' });
  const create = page.getByRole('button', { name: 'Token erzeugen' });
  await kind.selectOption('write');
  await page.getByLabel('Name des Tokens').fill('e2e-token');
  await expect(page.getByLabel('Gültigkeit in Tagen')).toHaveValue('30');
  await expect(page.getByText(/darf in allen Projekten schreiben/).first()).toBeVisible();
  await expect(create).toBeDisabled();
  await page.getByLabel(/Ich bestätige, dass dieses Token/).check();
  await expect(create).toBeEnabled();
  // The form itself caps a global write token at 30 days.
  const days = page.getByLabel('Gültigkeit in Tagen');
  await days.fill('31');
  expect(await days.evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true);
  await page.getByLabel('Gültigkeit in Tagen').fill('30');
  await create.click();
  const item = page.getByRole('listitem', { name: 'e2e-token' });
  await expect(item).toContainText('global mit Schreibrecht');
  await expect(item).toContainText('Gültig bis');

  await kind.selectOption('read');
  await expect(page.getByLabel(/Ich bestätige, dass dieses Token/)).toHaveCount(0);
  await item.getByRole('button', { name: /widerrufen/ }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await expect(item).toHaveCount(0);
});
