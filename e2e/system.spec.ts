import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });

test('diagnostics show the installed system and export only the previewed report', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/system');
  await expect(page.getByRole('heading', { name: 'Systemdiagnose' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Installation und Daten' })).toBeVisible();
  await page.getByRole('button', { name: 'Bericht anzeigen' }).click();
  const report = page.locator('pre');
  await expect(report).toContainText('"schema": 1');
  await expect(report).not.toContainText('"agents"');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Bericht herunterladen' }).click();
  expect((await download).suggestedFilename()).toBe('runlane-diagnostics.json');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('local onboarding checks readiness and records an idempotent local example', async ({
  page,
}) => {
  const runner = {
    id: 'test-runner',
    name: 'Prüf-Runner',
    kind: 'remote',
    status: 'offline',
    capabilities: {
      executors: ['codex-cli'],
      tools: ['local-example'],
      labels: [],
      os: 'linux',
      agent_auth: { 'codex-cli': 'missing' },
    },
  };
  await page.route('**/api/runners/readiness?*', (route) =>
    route.fulfill({ json: { runners: [runner] } }),
  );
  const calls: string[] = [];
  await page.route('**/api/diagnostics/example', async (route) => {
    calls.push(route.request().postDataJSON().request_id);
    await route.fulfill({ json: { ok: true, reason: 'ok', checked_at: new Date().toISOString() } });
  });
  await page.goto('/welcome/choice');
  await page.getByRole('button', { name: 'Lokales Git-Repository' }).click();
  await expect(page).toHaveURL(/\/welcome\/project$/);
  await page.getByLabel('Name', { exact: true }).fill('Lokale Alpha Probe');
  await page.getByLabel('Repository-Pfad auf dem Runner').fill('/example/alpha-repo');
  await page.getByRole('button', { name: 'Projekt anlegen' }).click();
  await expect(page).toHaveURL(/\/welcome\/runner\?project=lokale-alpha-probe$/);
  await page.getByRole('link', { name: 'Weiter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Einrichtung prüfen' })).toBeVisible();
  await expect(page.getByText('Repository verknüpft')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Runner verbinden oder neu starten' })).toBeVisible();
  const start = page.getByRole('button', { name: 'Lokales Beispiel starten', exact: true });
  await expect(start).toBeDisabled();
  runner.status = 'online';
  await page.getByRole('button', { name: 'Einrichtung prüfen' }).click();
  await expect(page.getByText(/Git fehlt/)).toBeVisible();
  await expect(page.getByText(/Melde dich in dieser CLI/)).toBeVisible();
  await expect(start).toBeDisabled();
  runner.capabilities.tools.push('git');
  await page.getByRole('button', { name: 'Einrichtung prüfen' }).click();
  await expect(start).toBeEnabled();
  await start.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByText(/Lokales Git-Beispiel erfolgreich/)).toBeVisible();
  expect(calls).toHaveLength(1);
  await page.reload();
  await expect(page.getByText(/Lokales Git-Beispiel erfolgreich/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Projektboard öffnen' })).toBeVisible();
  await page.getByRole('button', { name: 'Lokales Beispiel erneut starten' }).click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[0]).not.toBe(calls[1]);
});

test('onboarding shows the linked repository even if an older answer arrives late', async ({
  page,
}) => {
  let linked = () => {};
  const afterLink = new Promise<void>((resolve) => (linked = resolve));
  let first = true;
  await page.route('**/api/projects/*/repos', async (route) => {
    if (route.request().method() === 'POST') {
      const response = await route.fetch();
      await route.fulfill({ response });
      linked();
      return;
    }
    if (!first) return route.continue();
    first = false;
    // Read before the repository is linked, delivered after it.
    await afterLink;
    await route.fulfill({ json: { repos: [] } });
  });
  await page.goto('/welcome/choice');
  await page.getByRole('button', { name: 'Lokales Git-Repository' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Späte Antwort');
  await page.getByLabel('Repository-Pfad auf dem Runner').fill('/example/late-repo');
  await page.getByRole('button', { name: 'Projekt anlegen' }).click();
  await expect(page).toHaveURL(/\/welcome\/runner\?project=/);
  await page.getByRole('link', { name: 'Weiter', exact: true }).click();
  await expect(page.getByText('Repository verknüpft')).toBeVisible();
});
