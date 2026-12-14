import { expect, type Page } from '@playwright/test';

export const alphaViewports = [390, 768, 1024, 1440] as const;
export const alphaLanguages = ['de', 'en'] as const;
export const alphaThemes = ['light', 'dark'] as const;

export async function createAlphaProject(page: Page) {
  const response = await page.request.post('/api/projects', {
    data: {
      slug: 'alpha-matrix',
      name: 'Alpha Matrix',
      description: 'Synthetisches Abnahmeprojekt',
    },
  });
  expect(response.ok()).toBe(true);
  const { columns } = await response.json();
  const card = await page.request.post('/api/projects/alpha-matrix/cards', {
    data: { title: 'Höhe formatieren', column_id: columns[0].id, body: '42 m' },
  });
  expect(card.ok()).toBe(true);
  const {
    card: { ref },
  } = await card.json();
  expect(ref).toMatch(/^ALPHA-MATRIX-\d+$/);
  return ref as string;
}

export async function prepareAlphaPage(
  page: Page,
  language: 'de' | 'en',
  theme: 'light' | 'dark',
  width: number,
) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((value) => localStorage.setItem('werkbank.language', value), language);
}

export async function expectAlphaLayout(page: Page, language: 'de' | 'en') {
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  const duplicateIds = await page.locator('[id]').evaluateAll((nodes) => {
    const ids = nodes.map((node) => node.id);
    return ids.filter((id, index) => ids.indexOf(id) !== index);
  });
  expect(duplicateIds).toEqual([]);
}
