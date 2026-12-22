import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test('settings groups preserve drafts and search can reach source accounts on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings');
  const search = page.getByRole('searchbox', { name: 'Einstellungen durchsuchen' });
  await search.fill('Slack');
  const block = page.locator('#settings-flows');
  await expect(block).toBeVisible();
  await expect(page.locator('#settings-account')).toBeHidden();
  await block.getByText('Zugang für eine Quelle oder einen Chat hinzufügen').click();
  await block.getByRole('combobox', { name: 'Dienst' }).selectOption('slack');
  await block.getByLabel('Kontobezeichnung').fill('Testteam');
  const category = page.getByRole('combobox', { name: 'Bereiche', exact: true });
  await category.selectOption('people');
  await expect(block).toBeHidden();
  await expect(page.getByText(/Keine passenden Einstellungen/)).toBeVisible();
  await page.getByRole('button', { name: 'Filter löschen', exact: true }).click();
  await category.selectOption('services');
  await expect(block.getByLabel('Kontobezeichnung')).toHaveValue('Testteam');
  await search.fill('Slack');
  await block.getByLabel('Zugangsschlüssel').fill('test-token-for-preview');
  await block.getByRole('button', { name: 'Zugang speichern' }).click();
  const select = block.getByLabel('Zugang auswählen');
  await expect(select.locator('option', { hasText: 'Testteam' })).toHaveCount(1);
  await select.selectOption({ label: 'Testteam · Slack' });
  await block.getByLabel(/Kartenkürzel/).fill('WEB-12');
  await expect(block.getByLabel('Kanal-ID')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await block.getByRole('button', { name: 'Chatzugang entfernen' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await expect(block.getByLabel('Kanal-ID')).toBeHidden();
});

test('inbox only offers decisions in projects with the corresponding role', async ({ page }) => {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { user: { name: 'Team', id: 'p', role: 'member' } } }),
  );
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      json: {
        projects: [
          {
            id: 'a',
            slug: 'view',
            name: 'View',
            card_counts: {},
            permissions: { edit: false, review: false, manage: false },
          },
          {
            id: 'b',
            slug: 'dev',
            name: 'Dev',
            card_counts: {},
            permissions: { edit: true, review: false, manage: false },
          },
          {
            id: 'c',
            slug: 'review',
            name: 'Review',
            card_counts: {},
            permissions: { edit: false, review: true, manage: false },
          },
        ],
      },
    }),
  );
  await page.route('**/api/workspace?*', (route) =>
    route.fulfill({
      json: route.request().url().includes('view=counts')
        ? { count: 4, queued: false }
        : {
            rows: [
              ['one', 'a', 'VIEW-1', 'View question', 'waiting', 'needs_input', {}],
              ['two', 'b', 'DEV-1', 'Own question', 'waiting', 'needs_input', {}],
              ['three', 'b', 'DEV-2', 'Other approval', 'waiting', 'awaiting_approval', {}],
              ['four', 'c', 'REVIEW-1', 'Own approval', 'waiting', 'awaiting_approval', {}],
            ],
            next: null,
          },
    }),
  );
  await page.route('**/api/approvals?*', (route) =>
    route.fulfill({
      json: {
        approvals: [
          { id: 'one', card: { id: 'three' }, can_decide: false },
          { id: 'two', card: { id: 'four' }, can_decide: true },
        ],
      },
    }),
  );
  await page.goto('/inbox');
  const row = (title: string) => page.locator('a.row').filter({ hasText: title });
  await expect(row('View question')).toContainText('Karte öffnen');
  await expect(row('Own question')).toContainText('Antworten');
  await expect(row('Other approval')).toHaveAttribute('href', '/tasks/dev/DEV-2');
  await expect(row('Own approval')).toHaveAttribute('href', '/approvals/two');
  await page.getByLabel('Nur Vorgänge, die ich bearbeiten darf').check();
  await expect(row('Other approval')).toHaveCount(0);
  await expect(row('View question')).toHaveCount(0);
  await expect(page.locator('a.row')).toHaveCount(2);
});
test('owner can inspect coverage, configure a restricted test account and read local costs on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.request.post('/api/projects', {
    data: { name: 'Belegtest', slug: 'belegtest' },
  });
  expect(response.ok()).toBe(true);
  const project = (await response.json()).project.id;
  await page.goto('/settings');
  const search = page.getByRole('searchbox', { name: 'Einstellungen durchsuchen' });
  await search.fill('Konnektoren');
  const catalog = page.locator('#settings-capabilities');
  await catalog.getByText('Umfang und Prüfstand anzeigen').click();
  await catalog.getByRole('searchbox').fill('V37');
  await expect(catalog.getByRole('heading', { name: /Stripe/ })).toBeVisible();
  await expect(catalog.getByText('Live-Abnahme offen')).toBeVisible();
  await search.fill('Stripe');
  const flows = page.locator('#settings-flows');
  await flows.getByText('Zugang für eine Quelle oder einen Chat hinzufügen').click();
  await flows.getByRole('combobox', { name: 'Dienst' }).selectOption('stripe');
  await flows.getByLabel('Kontobezeichnung').fill('Testdaten');
  await flows.getByLabel(/Testkonto/).fill('acct_Fixture');
  await flows.getByLabel('Zugangsschlüssel').fill('rk_test_onlyFixture');
  await flows.getByRole('button', { name: 'Zugang speichern' }).click();
  const account = flows.getByLabel('Zugang auswählen');
  await expect(account.locator('option', { hasText: 'Testdaten' })).toHaveCount(1);
  await account.selectOption({ label: 'Testdaten · Stripe · Test' });
  await flows.getByText('Zahlungsstatus aus Stripe-Testereignissen').click();
  await expect(flows.getByText(/\/api\/stripe\/.*\/events/)).toBeVisible();
  await expect(flows.getByLabel(/Signaturgeheimnis/)).toBeVisible();
  await search.fill('Abrechnung');
  const billing = page.locator('#settings-billing');
  await billing.getByLabel('Projekt').selectOption(project);
  await expect(billing.getByText('Keine Reservierungen in diesem Projekt.')).toBeVisible();
  await billing.getByText('Preisversionen verwalten').click();
  await billing.getByLabel('Anbieterkennung').fill('offline-test');
  await billing.getByLabel('Genaue Modellkennung').fill('sample-model');
  await billing.getByLabel('Preis für Eingaben').fill('0,50');
  await billing.getByLabel('Preis für Ausgaben').fill('2');
  await billing.getByLabel('Preis für Werkzeuge').fill('0');
  await billing.getByLabel('Mindestbetrag je Versuch').fill('0');
  await billing.getByLabel('Gültig ab').fill('2026-01-01T10:00');
  await billing.getByRole('button', { name: 'Preisversion speichern' }).click();
  await expect(billing.getByText('Preisversion gespeichert.')).toBeVisible();
  await expect(billing.getByText(/offline-test · sample-model/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
test('Discord is bound to the selected project and channel with replies off by default', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.request.post('/api/projects', {
    data: { name: 'Chatbindung', slug: 'chatbindung' },
  });
  expect(response.ok()).toBe(true);
  const project = (await response.json()).project.id;
  await page.goto('/settings');
  await page.getByRole('searchbox', { name: 'Einstellungen durchsuchen' }).fill('Discord');
  const block = page.locator('#settings-flows');
  await block.getByText('Zugang für eine Quelle oder einen Chat hinzufügen').click();
  await block.getByRole('combobox', { name: 'Dienst' }).selectOption('discord');
  await block.getByLabel('Kontobezeichnung').fill('Thread-Test');
  await block.getByLabel('Zielprojekt').selectOption(project);
  await block.getByLabel('Discord-Server-ID').fill('100000000000000001');
  await block.getByLabel('Kanal-ID').fill('100000000000000002');
  await block.getByLabel('Zugangsschlüssel').fill('fixture.discord.token');
  await block.getByRole('button', { name: 'Zugang speichern' }).click();
  const select = block.getByLabel('Zugang auswählen');
  await expect(select.locator('option', { hasText: 'Thread-Test' })).toHaveCount(1);
  await select.selectOption({ label: 'Thread-Test · Discord' });
  await expect(block.getByText('Antworten sind für diesen Kanal ausgeschaltet.')).toBeVisible();
  await expect(block.getByLabel('Discord-Thread-ID')).toBeVisible();
  await expect(block.getByRole('button', { name: 'Antworten einschalten' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await block.getByRole('button', { name: 'Chatzugang entfernen' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await expect(block.getByLabel('Discord-Thread-ID')).toBeHidden();
});

test('settings use the workspace palette and load advanced forms only on demand', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (req) => calls.push(new URL(req.url()).pathname));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto('/settings');
  const account = page.locator('#settings-account section');
  await expect(account).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByRole('switch', { name: 'Automatik pausieren' })).toBeVisible();
  expect(calls).not.toContain('/api/models');
  await page.getByRole('button', { name: 'Agenten und Modelle', exact: true }).click();
  await expect(account).toBeHidden();
  await expect(page.locator('#settings-models > details')).toHaveAttribute('open', '');
  await expect.poll(() => calls.includes('/api/models')).toBe(true);
  await page.goto('/settings?google=denied');
  await expect(page.getByText('Die Anmeldung wurde bei Google abgebrochen.')).toBeInViewport();
  await page.goto('/settings#settings-runners');
  await expect(page.locator('#settings-runners > details > summary')).toBeInViewport();
});
