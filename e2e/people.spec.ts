/** Cards given to people: assigning, the avatar on the tile, "my cards" and own notifications. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('a card is given to a member and found again; the account has its own notifications', async ({
  page,
}) => {
  const owner = page.request;
  const made = await owner.post('/api/projects', { data: { slug: 'leute', name: 'Leute' } });
  const project = (await made.json()).project.id as string;
  const account = { email: 'dora@example.org', password: 'synthetic-dora-password' };
  const user = await (await owner.post('/api/team', { data: { ...account, name: 'Dora' } })).json();
  await owner.put(`/api/team/${user.id}/projects/${project}`, { data: { role: 'developer' } });
  const board = await (await owner.get('/api/projects/leute/board')).json();
  const column_id = board.columns[0].id as string;
  for (const title of ['Angebot prüfen', 'Logo tauschen']) {
    await owner.post(`/api/projects/${project}/cards`, { data: { column_id, title } });
  }

  await page.goto('/projects/leute/LEUTE-1');
  const assignee = page.getByRole('combobox', { name: 'Zuständig' });
  await expect(assignee.locator('option')).toHaveText(['Niemand', 'Agent', 'Ich', 'Dora']);
  await assignee.selectOption({ label: 'Dora' });
  await page.goto('/projects/leute');
  await expect(page.getByRole('img', { name: 'Zuständig: Dora' })).toBeVisible();

  await assignee.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('checkbox', { name: 'Meine Karten' }).check();
  await expect(page).toHaveURL(/[?&]mine=/);
  await expect(page.getByText('Angebot prüfen')).toBeHidden();
  await expect(page.getByText('Logo tauschen')).toBeHidden();

  // As Dora the same filter shows her card.
  await page.context().clearCookies();
  await owner.post('/api/auth/login', { data: account });
  await owner.post('/api/auth/password', {
    data: { current_password: account.password, new_password: `${account.password}-neu` },
  });
  await page.goto('/projects/leute?mine=1');
  await expect(page.getByText('Angebot prüfen')).toBeVisible();
  await expect(page.getByText('Logo tauschen')).toBeHidden();

  await page.goto('/settings');
  const mine = page.getByRole('region', { name: 'Benachrichtigungen' });
  await expect(mine.getByRole('radio', { name: 'Nur meine Karten' })).toBeChecked();
  await mine.getByRole('radio', { name: 'Alle meine Projekte' }).check();
  await mine.getByRole('button', { name: 'Auswahl speichern' }).click();
  await expect(mine.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(mine.getByRole('radio', { name: 'Alle meine Projekte' })).toBeChecked();
});
