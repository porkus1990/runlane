/**
 * AP 1.3: add and remove a connection, signed in with the shared owner (`owner.setup.ts`). The
 * check itself calls the real service and is therefore only tested on the server with fake HTTP.
 */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('ChatGPT uses runner login and OpenAI stores a separate API key', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  let status = 'chatgpt';
  await page.route('**/api/connections/codex-login', (route) =>
    route.fulfill({ json: { status, name: 'Eingebaut', wsl: true } }),
  );
  await page.goto('/settings');
  await expect(page.getByText('ChatGPT verbunden')).toBeVisible();
  const service = page.getByRole('combobox', { name: 'Dienst', exact: true });
  await page.getByLabel('Token', { exact: true }).fill('fake-github-value');
  await service.selectOption('chatgpt');
  await expect(page.getByText('Runner · Eingebaut (WSL)')).toBeVisible();
  await expect(page.getByText(/codex login status/)).toHaveCount(0);
  status = 'signedOut';
  await page.getByRole('button', { name: 'Anmeldung prüfen' }).click();
  await page.getByText('Anmeldung mit ChatGPT einrichten').click();
  await expect(page.getByText(/codex login status/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verbindung hinzufügen' })).toHaveCount(0);
  await service.selectOption('openai');
  const key = page.getByLabel('API-Schlüssel', { exact: true });
  await expect(key).toHaveValue('');
  await expect(page.getByLabel(/API-Schlüssel für Codex-Läufe/)).not.toBeChecked();
  await expect(page.getByLabel(/Test-Repository/)).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('Mein OpenAI');
  await key.fill('fake-openai-value-1234');
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  const item = page.getByRole('listitem', { name: 'Mein OpenAI' });
  await expect(item).toContainText('Nur zur Verbindungsprüfung');
  await expect(item).not.toContainText('fake-openai-value-1234');
  await expect(item.getByRole('button', { name: 'Prüfen' })).toBeVisible();
  page.once('dialog', (dialog) => void dialog.accept());
  await item.getByRole('button', { name: 'Löschen' }).click();
  await expect(item).toHaveCount(0);
});

test('a connection is stored, shown masked and deleted', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/settings');

  // Assembled at runtime so that secret scanners do not flag the source.
  const token = 'github_pat_' + 'e2eFake'.repeat(5) + 'Z9z9';
  await page.getByLabel('Name', { exact: true }).fill('Mein GitHub');
  await page.getByLabel('Token', { exact: true }).fill(token);
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();

  const item = page.getByRole('listitem', { name: 'Mein GitHub' });
  await expect(item).toContainText('github_pat_…Z9z9');
  await expect(item).toContainText('Ungeprüft');
  await expect(page.locator('body')).not.toContainText(token);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: 'Letzte Einträge anzeigen' }).click();
  await expect(page.getByText('secret.created', { exact: true }).first()).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  await item.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Noch keine gespeicherten API-Zugänge.')).toBeVisible();
});
