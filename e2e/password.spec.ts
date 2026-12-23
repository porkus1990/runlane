import { test, expect } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('owner creates a reset link and the member redeems it once', async ({ page, browser }) => {
  const email = 'reset-member@example.org';
  const created = await page.request.post('/api/team', {
    data: { name: 'Reset Member', email, password: 'synthetic-first-password' },
  });
  expect(created.ok()).toBe(true);

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Reset-Link für Reset Member' }).click();
  const link = page.getByLabel(/Einmal-Link/);
  await expect(link).toBeVisible();
  const url = await link.inputValue();
  expect(new URL(url).pathname).toBe('/reset');

  const member = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    locale: 'de-DE',
  });
  try {
    const view = await member.newPage();
    await view.goto(url);
    await expect(view.getByRole('heading', { name: 'Passwort zurücksetzen' })).toBeVisible();
    await view.getByLabel('Neues Passwort', { exact: true }).fill('synthetic-reset-passphrase');
    await view.getByLabel('Neues Passwort wiederholen').fill('synthetic-other-passphrase');
    await view.getByRole('button', { name: 'Passwort speichern' }).click();
    await expect(view.getByRole('alert')).toContainText('stimmen nicht überein');
    await view.getByLabel('Neues Passwort wiederholen').fill('synthetic-reset-passphrase');
    await view.getByRole('button', { name: 'Passwort speichern' }).click();
    await expect(view.getByText('Das Passwort wurde gespeichert')).toBeVisible();

    await view.getByRole('link', { name: 'Zur Anmeldung' }).click();
    await view.getByLabel('E-Mail').fill(email);
    await view.getByLabel('Passwort').fill('synthetic-reset-passphrase');
    await view.getByRole('button', { name: 'Anmelden' }).click();
    // The reset cleared the forced change: the member lands in the app.
    await expect(view).toHaveURL(/\/$/);
    expect((await view.request.get('/api/projects')).status()).toBe(200);

    // The link works only once.
    const again = await member.request.post('/api/auth/reset', {
      data: {
        token: new URL(url).hash.replace('#token=', ''),
        new_password: 'synthetic-third-passphrase',
      },
    });
    expect(again.status()).toBe(400);
    // Disable the member again, so other specs see only their own accounts as active.
    const id = created.ok() ? ((await created.json()) as { id: string }).id : '';
    const off = await page.request.patch(`/api/team/${id}`, { data: { disabled: true } });
    expect(off.status()).toBe(204);
  } finally {
    await member.close();
  }
});
