import { test, expect } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });
test('grant project access and revoke a member on a phone', async ({ page, browser }) => {
  const created = await page.request.post('/api/projects', {
    data: { name: 'Team Demo', slug: 'team-demo' },
  });
  expect(created.ok()).toBe(true);
  const added = await page.request.post('/api/projects/team-demo/cards', {
    data: {
      column_id: (await created.json()).columns[0].id,
      title: 'Nur zur Ansicht',
      body: 'Öffentliche Probe',
    },
  });
  expect(added.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings');
  const addMember = page.getByRole('button', { name: 'Mitglied hinzufügen' });
  await expect(addMember).toHaveAttribute('aria-expanded', 'false');
  await addMember.click();
  await page.getByLabel('Vollständiger Name').fill('Test Team');
  await page.locator('input[name=email]').first().fill('team@example.org');
  await page.getByLabel('Persönliches Passwort').fill('synthetic-team-password');
  await page.getByRole('button', { name: 'Mitglied anlegen' }).click();
  await expect(addMember).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Persönliches Passwort')).toBeHidden();
  const role = page.getByLabel('Test Team · Team Demo');
  await role.selectOption('viewer');
  await expect(role).toHaveValue('viewer');
  await expect(page.getByRole('status').filter({ hasText: 'Zugriff aktualisiert' })).toBeVisible();
  const member = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    locale: 'de-DE',
  });
  try {
    const view = await member.newPage();
    await view.goto('/login');
    await view.getByLabel('E-Mail').fill('team@example.org');
    await view.getByLabel('Passwort').fill('synthetic-team-password');
    await view.getByRole('button', { name: 'Anmelden' }).click();
    await expect(view.getByRole('heading', { name: 'Team Demo' })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Neues Projekt' })).toHaveCount(0);
    await view
      .getByRole('main')
      .getByRole('link', { name: /Team Demo/ })
      .click();
    await expect(view).toHaveURL(/board\?project=team-demo/);
    await view.getByRole('main').getByRole('link', { name: 'Board', exact: true }).click();
    await expect(view).toHaveURL(/projects\/team-demo/);
    await view.getByText('Nur zur Ansicht', { exact: true }).click();
    const card = view.getByRole('dialog', { name: 'TEAM-DEMO-1' });
    await expect(card.getByText('Öffentliche Probe')).toBeVisible();
    await expect(card.getByRole('textbox')).toHaveCount(0);
    await expect(card.getByRole('combobox')).toHaveCount(0);
    await expect(
      card.getByRole('button', { name: /Lauf starten|In Warteschlange stellen/ }),
    ).toHaveCount(0);
    await view.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(view.getByRole('button', { name: 'Neue Karte' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Sperren', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Aktion bestätigen' })
      .getByRole('button', { name: 'Bestätigen', exact: true })
      .click();
    await expect(page.getByRole('button', { name: 'Entsperren', exact: true })).toBeVisible();
    expect((await view.request.get('/api/auth/me')).status()).toBe(401);
  } finally {
    await member.close();
  }
});
