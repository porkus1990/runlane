/**
 * HU-5: accessibility scan of the main screens (board, card panel, dialog, team settings, login).
 * The scan lives in `support/a11y.ts` because axe-core is MPL-2.0 (DECISIONS E-08).
 */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { scanA11y } from './support/a11y.ts';

/** Known violations that cannot be fixed right now: rule -> reason. Keep empty where possible. */
const knownViolations: Record<string, string> = {};

async function expectClean(page: Page, label: string) {
  // Colours in the middle of a fade (disabled to enabled) are not what the user reads.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => !(a instanceof CSSTransition) || a.playState === 'finished'),
  );
  const found = await scanA11y(page, Object.keys(knownViolations));
  expect(found, label).toEqual([]);
}

test.describe('signed in', () => {
  test.use({ storageState: signedIn });

  for (const scheme of ['light', 'dark'] as const) {
    test(`board, card panel, dialog and team settings (${scheme})`, async ({ page }) => {
      // Without reduced motion a button is scanned halfway through fading in from disabled.
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const created = await page.request.post('/api/projects', {
        data: { name: `A11y ${scheme}`, slug: `a11y-${scheme}` },
      });
      expect(created.ok()).toBe(true);
      const columns = (await created.json()).columns as { id: string }[];
      const card = await page.request.post(`/api/projects/a11y-${scheme}/cards`, {
        data: { column_id: columns[0]!.id, title: 'Barrierefreie Karte', body: 'Text **fett**' },
      });
      expect(card.ok()).toBe(true);

      await page.goto(`/projects/a11y-${scheme}`);
      await expect(page.getByRole('region', { name: 'Ideen', exact: true })).toBeVisible();
      await expectClean(page, 'board');

      await page.getByText('Barrierefreie Karte').first().click();
      const panel = page.getByRole('dialog');
      await expect(panel).toBeVisible();
      await expectClean(page, 'card panel');
      await panel.getByRole('button', { name: 'Beschreibung bearbeiten' }).click();
      await expect(panel.getByRole('toolbar')).toBeVisible();
      await expectClean(page, 'card panel with editor toolbar');
      await page.keyboard.press('Escape');
      // Closing the panel navigates; a page load in the middle of that is aborted.
      await expect(panel).toBeHidden();

      await page.goto('/');
      await page.getByRole('button', { name: 'Neues Projekt' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectClean(page, 'dialog');
      await page.keyboard.press('Escape');

      await page.goto('/settings');
      await page.getByRole('button', { name: 'Mitglied hinzufügen' }).click();
      await expect(page.getByLabel('Vollständiger Name')).toBeVisible();
      await expectClean(page, 'team settings');

      await page.goto('/import');
      await expect(page.locator('.import-stages [aria-current="step"]')).toBeVisible();
      await expectClean(page, 'import');
    });
  }
});

test.describe('signed out', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`login (${scheme})`, async ({ browser }) => {
      const context = await browser.newContext({
        storageState: { cookies: [], origins: [] },
        locale: 'de-DE',
        colorScheme: scheme,
      });
      const page = await context.newPage();
      await page.goto('/login');
      await expect(page.getByLabel('E-Mail')).toBeVisible();
      await expectClean(page, 'login');
      await context.close();
    });
  }
});

test('the scan itself flags unnamed controls and low contrast', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<button id="x1"></button><input id="x2"><p id="x3" style="color:#bbb;background:#fff">Grau</p>',
    );
  });
  const rules = (await scanA11y(page)).map((v) => v.rule);
  expect(rules).toEqual(
    expect.arrayContaining(['button-name', 'form-field-label', 'color-contrast']),
  );
});
