/** AP 5.5: the rule table of the model choice `auto` in the settings, on a phone. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('repair a model list in the executor field and switch providers', async ({ page }) => {
  const project = await page.request.post('/api/projects', {
    data: { slug: 'wahl', name: 'Wahl' },
  });
  const { columns } = await project.json();
  const created = await page.request.post('/api/projects/wahl/cards', {
    data: {
      column_id: columns[0].id,
      title: 'Modellwahl',
      agent_config: { executor: 'gpt-one, gpt-two', model: 'auto' },
    },
  });
  expect(created.ok()).toBe(true);
  await page.route('**/api/models', (r) =>
    r.fulfill({
      json: {
        rules: [],
        executors: { 'codex-cli': { models: ['gpt-one'] }, 'claude-code': { models: ['sonnet'] } },
      },
    }),
  );
  await page.goto('/projects/wahl/WAHL-1');
  const panel = page.getByRole('main');
  await panel.getByText('Agent-Einstellungen').click();
  const executor = panel.getByLabel('Agent', { exact: true });
  const model = panel.getByLabel('Modell', { exact: true });
  await expect(panel.getByText(/Hier wurde eine Modellliste/)).toBeVisible();
  await executor.selectOption('codex-cli');
  await expect(executor).toHaveValue('codex-cli');
  await expect(model).toHaveValue('auto');
  await model.selectOption('gpt-one');
  await expect(model).toHaveValue('gpt-one');
  await executor.selectOption('claude-code');
  await expect(executor).toHaveValue('claude-code');
  await expect(model).toHaveValue('');
  await expect(model.locator('option[value="gpt-one"]')).toHaveCount(0);
  await model.selectOption('sonnet');
  await expect(model).toHaveValue('sonnet');
});

test('a rule is added, saved and reset', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/settings');
  await page.locator('#settings-models summary').first().click();

  await page.getByRole('button', { name: 'Regel hinzufügen' }).click();
  await page.getByRole('group', { name: 'Regel 4' }).getByLabel('Label (leer: egal)').fill('eilig');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Gespeichert\.$/ })).toBeVisible();
  await page.reload();
  await page.locator('#settings-models summary').first().click();
  await expect(page.getByRole('group', { name: 'Regel 4' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: 'Auf Standard zurücksetzen' }).click();
  await expect(page.getByRole('group', { name: 'Regel 4' })).toHaveCount(0);
});
