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
  await page.getByRole('button', { name: 'Konto und Team', exact: true }).click();
  await expect(block).toBeHidden();
  await expect(page.getByText(/Keine passenden Einstellungen/)).toBeVisible();
  await page.getByRole('button', { name: 'Filter löschen', exact: true }).click();
  await page.getByRole('button', { name: 'Verbindungen und Plugins', exact: true }).click();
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
  page.once('dialog', (dialog) => dialog.accept());
  await block.getByRole('button', { name: 'Chatzugang entfernen' }).click();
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
