/** AP 0.5: login, logout and the PWA manifest. The owner comes from `owner.setup.ts`. */
import { expect, test, type Page } from '@playwright/test';
import { owner, signedIn } from './support/owner.ts';

async function expectOwnerProfile(page: Page) {
  const account = page.locator('#settings-account');
  await expect(account.getByText(owner.name, { exact: true })).toBeVisible();
  await expect(account.getByText(owner.email, { exact: true })).toBeVisible();
  await expect(account.getByText('Besitzer', { exact: true })).toBeVisible();
  await expect(account.getByText('Diese Sitzung', { exact: true })).toBeVisible();
}

async function openSettings(page: Page, mobile = false) {
  if (mobile) await page.getByRole('button', { name: 'Hauptnavigation', exact: true }).click();
  const nav = mobile
    ? page.getByRole('dialog', { name: 'Hauptnavigation' })
    : page.locator('aside');
  await nav.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  return page.getByRole('dialog', { name: 'Einstellungen', exact: true });
}

test('login with wrong and right password, then log out', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel('E-Mail').fill(owner.email);
  await page.getByLabel('Passwort').fill('falsch-falsch-falsch');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('alert')).toHaveText('E-Mail oder Passwort ist falsch.');

  await page.getByLabel('Passwort').fill(owner.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Projekte', exact: true })).toBeVisible();

  const settings = await openSettings(page);
  await settings.getByRole('button', { name: 'Alle Einstellungen' }).click();
  await expectOwnerProfile(page);

  await page
    .getByRole('button', { name: /Mein Arbeitsbereich|Testbesitzer/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/login$/);
});

test('phone viewport: login works without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/login');
  await page.getByLabel('E-Mail').fill(owner.email);
  await page.getByLabel('Passwort').fill(owner.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Projekte', exact: true })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test.describe('settings shortcuts in the signed-in workspace', () => {
  test.use({ storageState: signedIn });

  for (const mobile of [false, true]) {
    test(`open settings shortcuts on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
      await page.setViewportSize({ width: mobile ? 390 : 1440, height: 844 });
      await page.goto('/inbox');

      const settings = await openSettings(page, mobile);
      await expect(settings).toBeVisible();
      await expect(page).toHaveURL(/\/inbox$/);
      await settings.getByRole('button', { name: 'Integrationen' }).click();
      await expect(page).toHaveURL(/\/integrations$/);
      await expect(page.getByRole('heading', { name: 'Integrationen', exact: true })).toBeVisible();

      await openSettings(page, mobile);
      await settings.getByRole('button', { name: 'Agenten und Limits' }).click();
      await expect(page).toHaveURL(/\/agents$/);
      await expect(page.getByRole('heading', { name: 'Agenten', exact: true })).toBeVisible();
      await expect(
        page.getByRole('button', { name: /Neue Läufe (pausieren|zulassen)/ }),
      ).toBeVisible();

      await openSettings(page, mobile);
      await settings.getByRole('button', { name: 'Alle Einstellungen' }).click();
      await expect(page).toHaveURL(/\/settings$/);
      await expectOwnerProfile(page);
    });
  }
});

test('the PWA manifest and its icons are served', async ({ request }) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.name).toBe('Runlane');
  expect(manifest.theme_color).toBe('#fcfcfa');
  expect(manifest.background_color).toBe(manifest.theme_color);
  const html = await (await request.get('/login', { headers: { Accept: 'text/html' } })).text();
  expect(html).toContain('<meta name="color-scheme" content="light"');
  expect(html).toContain('<meta name="theme-color" content="' + manifest.theme_color + '"');
  for (const icon of manifest.icons) {
    expect((await request.get(icon.src)).headers()['content-type']).toBe('image/png');
  }
});
