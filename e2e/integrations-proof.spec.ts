import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('every service of the directory says whether it is verified or experimental', async ({
  page,
}) => {
  await page.goto('/integrations');
  const cards = page.locator('article.product');
  await expect(cards.first()).toBeVisible();
  await expect(cards.locator('.proof')).toHaveCount(await cards.count());
  await expect(cards.filter({ hasText: 'GitHub' }).locator('.proof')).toContainText('Geprüft');
  await expect(cards.filter({ hasText: 'Gmail' }).locator('.proof')).toHaveText('Experimentell');
});
