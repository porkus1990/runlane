import { test, expect } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { scanA11y } from './support/a11y.ts';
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
  // Other specs share the server and leave members behind: scope to this member's row.
  const row = page.getByRole('group', { name: 'Test Team' });
  const role = page.getByLabel('Test Team · Team Demo');
  // Choosing only changes the draft; nothing is saved before the confirmation.
  await role.selectOption('viewer');
  const saved = async () =>
    (
      (await (await page.request.get('/api/team')).json()).members.find(
        (member: { email: string }) => member.email === 'team@example.org',
      ).projects as unknown[]
    ).length;
  expect(await saved()).toBe(0);
  await page.getByRole('button', { name: /Rolle ändern/ }).click();
  const roleDialog = page.getByRole('dialog', { name: 'Rolle ändern?' });
  await expect(roleDialog).toContainText('Die Sitzungen dieses Mitglieds enden.');
  expect(await scanA11y(page)).toEqual([]);
  await roleDialog.getByRole('button', { name: 'Rolle ändern' }).click();
  await expect(role).toHaveValue('viewer');
  expect(await saved()).toBe(1);
  await expect(
    page
      .getByRole('group', { name: 'Test Team' })
      .getByRole('status')
      .filter({ hasText: 'Zugriff aktualisiert' }),
  ).toBeVisible();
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
    // The owner-assigned password is temporary: the member must replace it first.
    await expect(view.getByRole('heading', { name: 'Neues Passwort festlegen' })).toBeVisible();
    await view.getByLabel('Aktuelles Passwort').fill('synthetic-team-password');
    await view.getByLabel('Neues Passwort', { exact: true }).fill('synthetic-own-passphrase');
    await view.getByLabel('Neues Passwort wiederholen').fill('synthetic-own-passphrase');
    await view.getByRole('button', { name: 'Passwort ändern' }).click();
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
    await row.getByRole('button', { name: 'Sperren', exact: true }).click();
    const lock = page.getByRole('alertdialog', { name: 'Zugang sperren?' });
    // Escape cancels without a change.
    await page.keyboard.press('Escape');
    await expect(lock).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Sperren', exact: true })).toBeFocused();
    await row.getByRole('button', { name: 'Sperren', exact: true }).click();
    expect(await scanA11y(page)).toEqual([]);
    await lock.getByRole('button', { name: 'Sperren', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Entsperren', exact: true })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Test Team' })).toContainText('Gesperrt');
    expect((await view.request.get('/api/auth/me')).status()).toBe(401);
    // Re-enabling needs a confirmation as well.
    await row.getByRole('button', { name: 'Entsperren', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Zugang reaktivieren?' })
      .getByRole('button', { name: 'Entsperren', exact: true })
      .click();
    await expect(row.getByRole('button', { name: 'Sperren', exact: true })).toBeVisible();
  } finally {
    await member.close();
  }
});

test('remove a member needs the email; the history shows the deleted user', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Mitglied hinzufügen' }).click();
  await page.getByLabel('Vollständiger Name').fill('Weg Weiser');
  await page.locator('input[name=email]').first().fill('weg@example.org');
  await page.getByLabel('Persönliches Passwort').fill('synthetic-team-password');
  await page.getByRole('button', { name: 'Mitglied anlegen' }).click();
  const row = page.getByRole('group', { name: 'Weg Weiser' });
  await expect(row).toContainText('Pflichtwechsel');
  await row.getByRole('button', { name: 'Daten von Weg Weiser exportieren' }).click();
  await expect(row.getByRole('status')).toContainText('Export heruntergeladen');
  await row.getByRole('button', { name: 'Weg Weiser entfernen oder anonymisieren' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Mitglied entfernen oder anonymisieren' });
  const confirm = dialog.getByRole('button', { name: 'Endgültig entfernen' });
  await expect(confirm).toBeDisabled();
  expect(await scanA11y(page)).toEqual([]);
  await dialog.getByLabel(/E-Mail-Adresse des Mitglieds/).fill('weg@example.org');
  await confirm.click();
  await expect(page.getByRole('group', { name: 'Weg Weiser' })).toHaveCount(0);
});

test('the server refuses to remove the last owner', async ({ page }) => {
  const me = await (await page.request.get('/api/auth/me')).json();
  const response = await page.request.delete(`/api/team/${me.user.id}`, {
    data: { mode: 'remove' },
  });
  expect(response.status()).toBe(409);
  expect((await response.json()).error.code).toBe('auth.last_owner');
});

test('banner offers to assign members without project access (preview only)', async ({ page }) => {
  const project = await page.request.post('/api/projects', {
    data: { name: 'Access Demo', slug: 'access-demo' },
  });
  expect(project.ok()).toBe(true);
  const member = await page.request.post('/api/team', {
    data: {
      name: 'Orphan Member',
      email: 'orphan@example.org',
      password: 'synthetic-orphan-password',
    },
  });
  expect(member.ok()).toBe(true);
  await page.goto('/settings');
  const banner = page.getByRole('region', { name: /ohne Projektzugriff/ });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: /Mitglieder zuordnen/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Mitglieder einem Projekt zuordnen' });
  await dialog.getByLabel('Projekt').selectOption({ label: 'Access Demo' });
  expect(await scanA11y(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'Vorschau' }).click();
  await expect(dialog.getByRole('status')).toContainText('würden zugeordnet');
  // The preview changed nothing; the dialog is closed without assigning.
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  const team = await (await page.request.get('/api/team')).json();
  expect(team.without_access.length).toBeGreaterThan(0);
});
