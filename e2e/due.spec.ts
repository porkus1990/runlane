/** Due dates on the tile, in the board filter and on the overview, in the browser's time zone. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn, timezoneId: 'Europe/Berlin' });
test.describe.configure({ mode: 'serial' });

/** Wednesday noon in Berlin. */
const NOW = new Date('2026-10-21T10:00:00.000Z');
const tile = (page: Page, title: string) =>
  page.getByTestId('board-columns').getByRole('listitem').filter({ hasText: title });

let ref = '';

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: signedIn });
  const api = context.request;
  const made = await api.post('/api/projects', { data: { slug: 'termine', name: 'Termine' } });
  expect([201, 409]).toContain(made.status());
  const board = await (await api.get('/api/projects/termine/board')).json();
  const column = (role: string) =>
    board.columns.find((c: { role: string }) => c.role === role).id as string;
  const add = async (title: string, due_at: string | null, role = 'backlog') => {
    const response = await api.post('/api/projects/termine/cards', {
      data: { title, column_id: column(role), due_at },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).card.ref as string;
  };
  ref = await add('Gestern fällig', '2026-10-20T10:00:00.000Z');
  await add('Heute fällig', '2026-10-21T06:00:00.000Z');
  await add('Sonntag fällig', '2026-10-25T12:00:00.000Z');
  await add('Nächste Woche', '2026-10-27T12:00:00.000Z');
  await add('Längst erledigt', '2026-10-01T12:00:00.000Z', 'done');
  await add('Ohne Datum', null);
  await context.close();
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
});

test('the tile names the date and says when it is overdue', async ({ page }) => {
  await page.goto('/projects/termine');
  await expect(tile(page, 'Gestern fällig')).toContainText('Überfällig 20.10.');
  await expect(tile(page, 'Heute fällig')).toContainText('Fällig 21.10.');
  await expect(tile(page, 'Heute fällig')).not.toContainText('Überfällig');
  await expect(tile(page, 'Längst erledigt')).toContainText('Fällig 1.10.');
  await expect(tile(page, 'Längst erledigt')).not.toContainText('Überfällig');
  await expect(tile(page, 'Ohne Datum')).not.toContainText('ällig');
});

test('filtering for overdue and for this week, kept in the address', async ({ page }) => {
  await page.goto('/projects/termine');
  await page.getByRole('button', { name: /^Filter/ }).click();
  const due = page.getByLabel('Fälligkeit');
  await due.selectOption({ label: 'Überfällig' });
  await expect(page).toHaveURL(/due=overdue/);
  await expect(page.getByTestId('board-columns').getByRole('listitem')).toHaveCount(1);
  await expect(tile(page, 'Gestern fällig')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Filter (1)' })).toBeVisible();

  await due.selectOption({ label: 'Diese Woche' });
  await expect(page.getByTestId('board-columns').getByRole('listitem')).toHaveCount(2);
  await page.reload();
  await expect(page.getByTestId('board-columns').getByRole('listitem')).toHaveCount(2);
  await expect(tile(page, 'Sonntag fällig')).toBeVisible();
});

test('the overview lists overdue cards apart, and the date is set in the order details', async ({
  page,
}) => {
  await page.goto('/');
  const overdue = page.getByRole('region', { name: /^Überfällig/ });
  await expect(overdue.getByText('Gestern fällig')).toBeVisible();
  await expect(overdue.getByText('Längst erledigt')).toHaveCount(0);
  await expect(overdue.getByText('Heute fällig')).toHaveCount(0);

  await overdue.getByRole('link', { name: /Gestern fällig/ }).click();
  const details = page.getByRole('complementary', { name: 'Auftragsdetails' });
  const field = details.getByLabel('Fällig');
  await expect(field).toHaveValue('2026-10-20T12:00');
  await field.fill('2026-10-30T12:00');
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/cards/' + ref) && r.request().method() === 'PATCH' && r.ok(),
  );
  await field.press('Enter');
  await saved;
  await page.goto('/projects/termine');
  await expect(tile(page, 'Gestern fällig')).toContainText('Fällig 30.10.');
});
