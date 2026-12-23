/** AP 6.5: help pages and setup assistant, on a desktop and a phone. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** Set `HELP_SHOTS` to a path prefix to keep screenshots. */
async function shot(page: Page, name: string) {
  const prefix = process.env['HELP_SHOTS'];
  if (prefix) await page.screenshot({ path: `${prefix}-${name}.png`, fullPage: true });
}

for (const [device, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 360, height: 780 }],
] as const) {
  test(`help pages fit the screen: ${device}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/help');
    const links = page.getByRole('navigation', { name: 'Hilfethemen' }).getByRole('link');
    // The page is loaded lazily: wait for the list before reading it.
    await expect(links.nth(5)).toBeVisible();
    const names = await links.allInnerTexts();
    expect(names.length).toBeGreaterThan(5);
    for (const name of names) {
      await links.getByText(name, { exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
      expect(await overflow(page), name).toBeLessThanOrEqual(0);
    }
    await links.getByText('GitHub, Gitea und GitLab').click();
    await shot(page, `help-${device}`);
  });

  test(`setup assistant: skip through to the first project (${device})`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/welcome');
    await expect(page.getByRole('heading', { name: '1. Besitzer' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Besitzer' })).toBeVisible();
    await shot(page, `welcome-owner-${device}`);
    await page.getByRole('link', { name: 'Weiter', exact: true }).click();
    await page.getByRole('button', { name: 'GitHub', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Verbindung', exact: true })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, `welcome-connection-${device}`);
    await page.getByRole('link', { name: /^(Weiter|Überspringen)$/ }).click();
    await expect(page.getByRole('heading', { name: 'Erstes Projekt' })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, `welcome-project-${device}`);

    await page.getByLabel('Name', { exact: true }).fill(`Start ${device}`);
    await page.getByRole('button', { name: 'Projekt anlegen' }).click();
    await expect(page).toHaveURL(new RegExp(`/welcome/runner\\?project=start-${device}$`));
    await expect(page.getByRole('heading', { name: 'Runner', exact: true }).first()).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await shot(page, `welcome-runner-${device}`);
    await page.getByRole('link', { name: 'Weiter', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/welcome/verify\\?project=start-${device}$`));
  });
}
