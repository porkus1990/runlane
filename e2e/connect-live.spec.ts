import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PublicConnection } from '../packages/shared/src/entities/connection.ts';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

// Keep the real application endpoints on the shared local test server. Checking a connection
// would make an upstream request, so even an unexpected check is blocked at the browser boundary.
test.beforeEach(async ({ baseURL, page }) => {
  const origin = new URL(baseURL!);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(origin.hostname);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin !== origin.origin ||
      /^\/api\/connections\/[^/]+\/check\/?$/.test(url.pathname)
    ) {
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
});

async function createAccount(
  request: APIRequestContext,
  type: 'linear' | 'jira' | 'sentry',
  secret: string,
  config: Record<string, string> = {},
) {
  const name = `Connect E2E ${type} ${randomUUID()}`;
  const response = await request.post('/api/connections', { data: { name, type, config, secret } });
  expect(response.status(), await response.text()).toBe(201);
  const { connection } = (await response.json()) as { connection: PublicConnection };
  return connection;
}

async function readAccount(request: APIRequestContext, name: string) {
  const response = await request.get('/api/connections');
  expect(response.ok(), await response.text()).toBe(true);
  const { connections } = (await response.json()) as { connections: PublicConnection[] };
  const matches = connections.filter((connection) => connection.name === name);
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

async function removeAccount(request: APIRequestContext, id: string) {
  const response = await request.delete(`/api/connections/${id}`);
  expect(response.status(), await response.text()).toBe(204);
}

async function openAccount(page: Page, provider: string, account: PublicConnection) {
  await page.goto('/integrations');
  await page.getByRole('button', { name: `${provider} · Verwalten`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: provider, exact: true });
  await expect(dialog).toBeVisible();
  const chooser = dialog.getByLabel('Gespeicherter Zugang', { exact: true });
  if (await chooser.count()) await chooser.selectOption(account.id);
  await expect(dialog.getByLabel('Kontobezeichnung', { exact: true })).toHaveValue(account.name);
  return dialog;
}

async function blockProviderChecks(page: Page, id: string) {
  const attempts: string[] = [];
  await page.route(`**/api/connections/${id}/check`, (route) => {
    attempts.push(route.request().method());
    return route.fulfill({
      status: 502,
      json: { error: { code: 'common.network', message: 'Synthetic check failure.' } },
    });
  });
  return attempts;
}

test('a failed live connector check can be retried and the stored token can be replaced', async ({
  page,
}) => {
  const original = 'synthetic-linear-credential-old1';
  const replacement = 'synthetic-linear-credential-new2';
  const account = await createAccount(page.request, 'linear', original);
  try {
    const attempts = await blockProviderChecks(page, account.id);
    const dialog = await openAccount(page, 'Linear', account);
    const secret = dialog.getByLabel('Persönlicher API-Schlüssel', { exact: true });
    const check = dialog.getByRole('button', { name: 'Zugang prüfen', exact: true });
    const error = dialog.getByRole('alert');

    await expect(dialog.getByRole('status')).toHaveText('Noch keine abgeschlossene Prüfung.');
    await expect(secret).toHaveValue('');
    await check.click();
    await expect(error).toHaveText('Der Server ist nicht erreichbar.');
    await expect(dialog).toBeVisible();
    await expect(check).toBeEnabled();
    expect(attempts).toEqual(['POST']);
    expect(await readAccount(page.request, account.name)).toMatchObject({
      id: account.id,
      status: 'unchecked',
      secret_hint: '…old1',
    });

    await check.click();
    await expect.poll(() => attempts.length).toBe(2);
    await expect(error).toHaveText('Der Server ist nicht erreichbar.');
    await expect(check).toBeEnabled();
    await secret.fill(replacement);
    await dialog.getByRole('button', { name: 'Speichern und prüfen', exact: true }).click();
    await expect.poll(() => attempts.length).toBe(3);
    await expect(error).toHaveText('Der Server ist nicht erreichbar.');
    await expect(secret).toHaveValue('');
    expect(attempts).toEqual(['POST', 'POST', 'POST']);
    expect(await readAccount(page.request, account.name)).toMatchObject({
      id: account.id,
      status: 'unchecked',
      secret_hint: '…new2',
    });
  } finally {
    await removeAccount(page.request, account.id);
  }
});

test('changing either Jira target field in the live dialog requires a new token', async ({
  page,
}) => {
  const original = { tenant: 'old-fixture', email: 'previous@example.invalid' };
  const updated = { tenant: 'new-fixture', email: 'updated@example.invalid' };
  const account = await createAccount(
    page.request,
    'jira',
    'synthetic-jira-credential-old1',
    original,
  );
  try {
    const attempts = await blockProviderChecks(page, account.id);
    const dialog = await openAccount(page, 'Jira', account);
    const email = dialog.getByLabel('E-Mail-Adresse des Kontos', { exact: true });
    const tenant = dialog.getByLabel('Cloud-Subdomain', { exact: true });
    const secret = dialog.getByLabel('Atlassian-API-Token', { exact: true });
    const save = dialog.getByRole('button', { name: 'Speichern und prüfen', exact: true });

    await expect(secret).toHaveJSProperty('required', false);
    await email.fill(updated.email);
    await expect(secret).toHaveJSProperty('required', true);
    await expect(save).toBeDisabled();
    await email.press('Enter');
    await email.fill(original.email);
    await expect(dialog.getByRole('button', { name: 'Zugang prüfen', exact: true })).toBeEnabled();
    await tenant.fill(updated.tenant);
    await expect(secret).toHaveJSProperty('required', true);
    await expect(save).toBeDisabled();
    await tenant.press('Enter');
    expect(attempts).toEqual([]);
    expect(await readAccount(page.request, account.name)).toMatchObject({
      id: account.id,
      config: original,
      secret_hint: '…old1',
    });

    await email.fill(updated.email);
    await secret.fill('synthetic-jira-credential-new2');
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText('Der Server ist nicht erreichbar.');
    expect(attempts).toEqual(['POST']);
    expect(await readAccount(page.request, account.name)).toMatchObject({
      id: account.id,
      config: updated,
      secret_hint: '…new2',
    });
  } finally {
    await removeAccount(page.request, account.id);
  }
});

test('GitHub setup stores credentials once and only deletes them after confirmation', async ({
  page,
}) => {
  const name = 'GitHub ' + randomUUID();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/connections/*/check', (route) =>
    route.fulfill({ status: 502, json: { error: { code: 'common.network' } } }),
  );
  await page.goto('/integrations');
  await page.getByRole('button', { name: 'GitHub · Verbinden' }).click();
  const dialog = page.getByRole('dialog', { name: 'GitHub' });
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Token', { exact: true }).fill('synthetic-github-credential-abcd');
  const checked = page.waitForResponse('**/api/connections/*/check');
  await dialog.getByRole('button', { name: 'Verbinden', exact: true }).click();
  await checked;
  const row = dialog.getByRole('listitem', { name });
  await expect(row).toContainText('Ungeprüft');
  const saved = await readAccount(page.request, name);
  expect(saved.status).toBe('unchecked');
  expect(JSON.stringify(saved)).not.toContain('synthetic-github-credential-abcd');
  await row.getByRole('button', { name: 'Löschen' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Abbrechen', exact: true })
    .click();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Löschen' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await expect(dialog.getByLabel('Token', { exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'GitHub · Verbinden' })).toBeVisible();
});

test('inline Gmail setup requests consent and disabling the plugin keeps the shared Google client', async ({
  page,
}) => {
  const name = 'Google ' + randomUUID();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/integrations');
  await page.getByRole('button', { name: /Gmail ·/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Gmail', exact: true });
  await expect(dialog.getByLabel('Weiterleitungs-URL')).toHaveValue(/\/api\/google\/callback$/);
  await dialog.getByRole('button', { name: 'Installieren' }).click();
  await dialog.getByRole('button', { name: 'Rechte prüfen' }).click();
  const enable = dialog.getByRole('button', { name: 'Aktivieren', exact: true });
  await expect(enable).toBeDisabled();
  await dialog.getByLabel('Ich habe die Angaben geprüft').check();
  await enable.click();
  const disable = dialog.getByRole('button', { name: 'Dienst deaktivieren' });
  await expect(disable).toBeVisible();
  await dialog.getByLabel('Bezeichnung', { exact: true }).fill(name);
  await dialog.getByLabel('Client-ID', { exact: true }).fill('runlane-test-client');
  await dialog.getByLabel('Client-Schlüssel', { exact: true }).fill('synthetic-google-secret');
  await dialog.getByRole('button', { name: 'Google-Client anlegen' }).click();
  await expect(dialog.getByRole('listitem', { name })).toContainText('Noch nicht verbunden');
  const account = await readAccount(page.request, name);
  try {
    expect(account.type).toBe('google');
    const auth = await page.request.post('/api/connections/' + account.id + '/google/authorize', {
      data: { drive: false },
    });
    expect(auth.ok(), await auth.text()).toBe(true);
    const oauth = new URL((await auth.json()).url);
    expect(oauth.hostname).toBe('accounts.google.com');
    expect(oauth.searchParams.get('scope')).toContain('gmail');
    await disable.click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: /Google Kalender ·/ }).click();
    await expect(page.getByRole('dialog').getByRole('listitem', { name })).toBeVisible();
    expect((await readAccount(page.request, name)).id).toBe(account.id);
    const plugins = (await (await page.request.get('/api/plugins')).json()).plugins;
    expect(
      plugins.find((plugin: { plugin_id: string }) => plugin.plugin_id === 'gmail').enabled,
    ).toBe(false);
  } finally {
    await removeAccount(page.request, account.id);
    await page.request.delete('/api/plugins/gmail');
  }
});
test('mobile Sentry target changes require a replacement token and persist in the project', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const projectResponse = await page.request.post('/api/projects', {
    data: { name: 'Sentry-Test', slug: 'sentry-target' },
  });
  expect(projectResponse.ok()).toBe(true);
  const project = (await projectResponse.json()).project.id;
  const config = { organization: 'demo-org', sentryProject: 'frontend', project };
  const account = await createAccount(page.request, 'sentry', 'synthetic-sentry-key-old1', config);
  try {
    const attempts = await blockProviderChecks(page, account.id);
    const dialog = await openAccount(page, 'Sentry', account);
    const organization = dialog.getByLabel('Sentry-Organisationsslug');
    const sentryProject = dialog.getByLabel('Sentry-Projektslug');
    const secret = dialog.locator('input[type=password]');
    await expect(organization).toHaveValue(config.organization);
    await expect(dialog.getByRole('combobox', { name: 'Zielprojekt' })).toHaveValue(project);
    await expect(sentryProject).toHaveValue('frontend');
    await expect(secret).toHaveJSProperty('required', false);
    await sentryProject.fill('backend');
    await expect(secret).toHaveJSProperty('required', true);
    const save = dialog.getByRole('button', { name: 'Speichern und prüfen', exact: true });
    await expect(save).toBeDisabled();
    await secret.fill('synthetic-sentry-key-new2');
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText('Der Server ist nicht erreichbar.');
    expect(attempts).toEqual(['POST']);
    expect(await readAccount(page.request, account.name)).toMatchObject({
      id: account.id,
      config: { ...config, sentryProject: 'backend' },
      secret_hint: '…new2',
    });
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await removeAccount(page.request, account.id);
  }
});
