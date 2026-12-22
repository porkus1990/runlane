/** WERKBANK-14: card kinds of plugins in the card panel. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('a plugin card kind can be chosen and left again', async ({ page }) => {
  // Faked list: enabling a real plugin would change the server that all specs share.
  await page.route('**/api/plugins', (route) =>
    route.fulfill({
      json: {
        plugins: [
          {
            plugin_id: 'gmail',
            enabled: true,
            problem: null,
            description: { ui: [], card_kinds: [{ id: 'email', label: 'E-Mail' }] },
          },
        ],
      },
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Neues Projekt' }).click();
  const project = page.getByRole('dialog', { name: 'Neues Projekt' });
  await project.getByLabel('Name').fill('Kartentypen');
  await project.getByLabel('Kürzel').fill('typen');
  await project.getByRole('button', { name: 'Projekt anlegen' }).click();
  await expect(page).toHaveURL(/\/projects\/typen$/);

  await page.getByRole('button', { name: 'Karte in „Ideen“ anlegen' }).click();
  const title = page.getByLabel('Titel der neuen Karte');
  await title.fill('Angebot mailen');
  await title.press('Enter');
  await expect(page.getByRole('listitem').filter({ hasText: 'Angebot mailen' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Angebot mailen/ }).click();

  const kind = page.getByRole('dialog').getByLabel('Typ', { exact: true });
  const saved = () => page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  let response = saved();
  await kind.selectOption({ label: 'E-Mail' });
  await response;
  await page.reload();
  await expect(kind).toHaveValue('custom:email');

  response = saved();
  await kind.selectOption('code');
  expect((await (await response).json()).card.custom_kind).toBeNull();
});
