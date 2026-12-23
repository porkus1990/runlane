/** AP 3.5: notification settings, on a phone-sized screen. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn, viewport: { width: 360, height: 780 } });

test('ntfy is configured, saved and the service worker is served', async ({ page }) => {
  await page.goto('/settings');
  await page.locator('#settings-notifications summary').first().click();
  const section = page.locator('form', { has: page.getByText('Wobei benachrichtigen?') });
  await section.getByLabel('Über ntfy senden').check();
  await section.getByLabel('ntfy-Server').fill('http://localhost:1');
  await section.getByLabel('Thema').fill('runlane-e2e');
  await section.getByRole('button', { name: 'Benachrichtigungen speichern' }).click();
  await expect(section.getByText('Gespeichert.', { exact: true })).toBeVisible();

  // A loopback target is refused by the outbound address guard (reported as not allowed).
  await section.getByRole('button', { name: 'Testnachricht senden' }).click();
  await expect(section.getByText('Das Ziel ist nicht zulässig.')).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // Switched off again: other specs share the server.
  await section.getByLabel('Über ntfy senden').uncheck();
  await section.getByRole('button', { name: 'Benachrichtigungen speichern' }).click();

  const worker = await page.request.get('/sw.js');
  expect(worker.headers()['content-type']).toContain('javascript');
});
