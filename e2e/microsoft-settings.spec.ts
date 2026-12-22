import { test, expect } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });

test('mobile settings expose separate Microsoft grants and work-item credentials without live consent', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: string[] = [];
  await page.route('**/api/graph/connections', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    expect(data.enabled).toBe(false);
    await route.fulfill({ response, json: { ...data, enabled: true } });
  });
  await page.route(
    /^https:\/\/(login\.microsoftonline\.com|graph\.microsoft\.com|dev\.azure\.com)\//,
    async (route) => {
      requests.push(route.request().url());
      await route.abort();
    },
  );
  await page.goto('/settings');
  const search = page.getByRole('searchbox', { name: 'Einstellungen durchsuchen' });
  await search.fill('SharePoint');
  const block = page.locator('#settings-microsoft-graph');
  await block.getByText('Zugänge, Outlook und Dateiquellen').click();
  const add = block.getByRole('button', { name: 'Microsoft-Verbindung hinzufügen' });
  await add.click();
  const modal = page.getByRole('dialog');
  const options = modal.getByRole('combobox', { name: 'Microsoft-Dienst' });
  await options.selectOption('sharepoint');
  await expect(modal.getByLabel('SharePoint-Website-ID')).toBeVisible();
  await expect(modal.getByLabel('Dokumentbibliothek-ID')).toBeVisible();
  await options.selectOption('mail');
  await expect(modal.getByLabel('SharePoint-Website-ID')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await search.fill('Azure DevOps');
  const flows = page.locator('#settings-flows');
  await flows.getByText('Zugang für eine Quelle oder einen Chat hinzufügen').click();
  await flows.getByRole('combobox', { name: 'Dienst', exact: true }).selectOption('azure_devops');
  const access = flows.getByLabel('Azure-DevOps-Zugriff', { exact: true });
  await access.selectOption('repos');
  await expect(flows.getByLabel(/Azure-DevOps-Repository-ID/)).toBeVisible();
  await access.selectOption('work_items');
  await expect(flows.getByLabel(/Azure-DevOps-Repository-ID/)).toHaveCount(0);
  await expect(flows.getByLabel(/Bestehende Work-Item-ID/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(requests).toEqual([]);
});
