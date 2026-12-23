import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { scanA11y } from './support/a11y.ts';

test.use({ storageState: signedIn });

// The server rule is covered in `sync-stale.test.ts`; hours cannot pass in a browser test.
test('overview and diagnostics name a stopped sync until it succeeds again', async ({ page }) => {
  let stale = [
    {
      source_id: 'demo',
      name: 'Ticketliste',
      last_success_at: '2026-01-05T08:00:00.000Z',
      reason: 'unauthorized',
    },
  ];
  await page.route('**/api/diagnostics/sync', (route) => route.fulfill({ json: { stale } }));
  for (const path of ['/', '/system']) {
    await page.goto(path);
    const notice = page.getByRole('region', { name: 'Abgleich steht still' });
    await expect(notice).toContainText('Ticketliste');
    await expect(notice).toContainText('Letzter Erfolg');
    await expect(notice).toContainText('Der Zugang wird abgelehnt.');
    await expect(notice.getByRole('link', { name: 'Quelle öffnen' })).toHaveAttribute(
      'href',
      '/settings#settings-sync-sources',
    );
  }
  // The header button fades in from its disabled state once the projects are there.
  await expect.poll(() => scanA11y(page)).toEqual([]);
  stale = [];
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('Abgleich steht still')).toHaveCount(0);
});
