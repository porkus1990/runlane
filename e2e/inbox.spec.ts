import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

/** The menu entry must show its whole label: nothing may be cut off with an ellipsis. */
async function expectWholeLabel(page: Page, label: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  const menu = page.locator(width > 1000 ? 'aside nav' : '.dock');
  const entry = menu.getByText(label, { exact: true });
  await expect(entry).toBeVisible();
  // A two-digit counter takes the most room next to the label.
  if (width > 1000)
    await menu.locator('a[href="/inbox"]').evaluate((link) => {
      const badge = link.querySelector('.num') ?? link.appendChild(document.createElement('b'));
      badge.className = 'num';
      badge.textContent = '88';
    });
  // Polled: the sidebar animates its width when the viewport crosses a breakpoint.
  await expect
    .poll(() => entry.evaluate((el) => el.scrollWidth - el.clientWidth), {
      message: `${label} at ${width}px`,
    })
    .toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

test('waiting cards are collapsed, separate and not counted', async ({ page }) => {
  const project = await (
    await page.request.post('/api/projects', { data: { name: 'Ablage', slug: 'ablage' } })
  ).json();
  const column = project.columns.find((c: { role: string }) => c.role === 'waiting');
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { level: 1, name: 'Braucht dich' })).toBeVisible();
  await expect(page.getByText('Lädt …')).toHaveCount(0);
  const badge = page.locator('aside nav a[href="/inbox"] .num');
  const before = (await badge.count()) ? await badge.textContent() : null;
  const added = await page.request.post('/api/projects/ablage/cards', {
    data: { column_id: column.id, title: 'Importierter Altfall' },
  });
  expect(added.ok()).toBe(true);
  const link = page.getByRole('link', { name: /Importierter Altfall/ });
  const section = page.locator('details.waiting-list');
  await expect(section.locator('summary')).toContainText('Wartet');
  await expect(section).not.toHaveAttribute('open', '');
  await expect(link).toBeHidden();
  await section.locator('summary').click();
  await expect(link).toContainText('Keine Entscheidung offen');
  if (before) await expect(badge).toHaveText(before);
  else await expect(badge).toHaveCount(0);
});

test('the menu label is never cut off, in German and English', async ({ page }) => {
  await page.goto('/');
  for (const width of [1440, 1024, 390, 320]) await expectWholeLabel(page, 'Braucht dich', width);
  await page.evaluate(() => localStorage.setItem('runlane.language', 'en'));
  await page.reload();
  for (const width of [1440, 1024, 390, 320]) await expectWholeLabel(page, 'Needs you', width);
});
