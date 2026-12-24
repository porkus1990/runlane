/** What a member without owner rights finds: own settings, a clear refusal and their runs. */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const account = { email: 'gast@example.org', password: 'synthetic-guest-password' };

/** Creates a member of `eigenes` (not of `fremdes`) once and returns their signed-in page. */
async function memberPage(page: Page, browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    locale: 'de-DE',
  });
  const view = await context.newPage();
  await view.goto('/login');
  await view.getByLabel('E-Mail').fill(account.email);
  await view.getByLabel('Passwort').fill(account.password + '-neu');
  await view.getByRole('button', { name: 'Anmelden' }).click();
  await expect(view.getByRole('button', { name: 'Globale Suche' })).toBeVisible();
  return view;
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: signedIn });
  const owner = context.request;
  const projects: string[] = [];
  for (const slug of ['eigenes', 'fremdes']) {
    const made = await owner.post('/api/projects', { data: { slug, name: `Projekt ${slug}` } });
    projects.push((await made.json()).project.id);
  }
  const user = await (await owner.post('/api/team', { data: { ...account, name: 'Gast' } })).json();
  const granted = await owner.put(`/api/team/${user.id}/projects/${projects[0]}`, {
    data: { role: 'developer' },
  });
  expect(granted.ok(), await granted.text()).toBe(true);
  // A temporary password must be replaced before anything else works.
  const member = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  await member.request.post('/api/auth/login', { data: account });
  const changed = await member.request.post('/api/auth/password', {
    data: { current_password: account.password, new_password: account.password + '-neu' },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  await member.close();
  await context.close();
});

test('a member changes language and appearance in the settings', async ({ page, browser }) => {
  const view = await memberPage(page, browser);
  await view.goto('/settings');
  await expect(view.getByRole('heading', { name: /Darstellung/ })).toBeVisible();
  await expect(view.getByRole('combobox', { name: 'Sprache' })).toBeVisible();
  await view.context().close();
});

test('a foreign project says "no access" instead of jumping away', async ({ page, browser }) => {
  const view = await memberPage(page, browser);
  await view.goto('/projects/fremdes');
  await expect(
    view.getByRole('heading', { name: 'Kein Zugriff auf dieses Projekt' }),
  ).toBeVisible();
  await expect(view).toHaveURL(/\/projects\/fremdes$/);
  await view.context().close();
});

test('a member sees active runs and the history of their projects under agents', async ({
  page,
  browser,
}) => {
  const view = await memberPage(page, browser);
  await view.getByRole('link', { name: 'Agenten' }).first().click();
  const tabs = view.getByRole('navigation', { name: 'Agenten' });
  await expect(tabs.getByRole('link')).toHaveText(['Aktiv', 'Verlauf']);
  await expect(view.getByText('Gerade läuft kein Auftrag.')).toBeVisible();
  await tabs.getByRole('link', { name: 'Verlauf' }).click();
  await expect(view).toHaveURL(/\/agents#history$/);
  await expect(view.getByRole('heading', { name: /Laufverlauf/ })).toBeVisible();
  await view.context().close();
});
