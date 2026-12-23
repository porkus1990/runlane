/** HU-4: a column with many cards renders a window, "show more" reveals the rest, drag and drop works. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test('a column of 120 cards shows a window, loads more and accepts a drop', async ({ page }) => {
  test.setTimeout(120_000);
  const project = await page.request.post('/api/projects', {
    data: { slug: 'big-board', name: 'Big Board' },
  });
  expect(project.ok()).toBe(true);
  const { columns } = await project.json();
  const [ideas, ready] = columns as { id: string; name: string }[];
  const create = async (title: string, columnId: string) => {
    const response = await page.request.post('/api/projects/big-board/cards', {
      data: { title, column_id: columnId },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).card as { id: string };
  };
  for (let i = 1; i <= 120; i += 1) await create(`Karte ${String(i).padStart(3, '0')}`, ready!.id);
  const mover = await create('Wandernde Karte', ideas!.id);

  await page.goto('/projects/big-board');
  const target = column(page, ready!.name);
  await expect(target.getByRole('listitem')).toHaveCount(50);
  const more = target.getByRole('button', { name: /Weitere 50 anzeigen \(70 übrig\)/ });
  await expect(more).toBeVisible();
  await expect(target.getByRole('status')).toHaveText('50 von 120 Karten angezeigt');

  // Drop the card between two visible cards of the windowed column.
  const from = (await page.getByRole('button', { name: /Wandernde Karte/ }).boundingBox())!;
  const anchor = (await target.getByRole('listitem').nth(2).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(anchor.x + 40, anchor.y + anchor.height - 4, { steps: 20 });
  await page.mouse.up();
  await expect(target.getByRole('listitem').filter({ hasText: 'Wandernde Karte' })).toBeVisible();
  const board = await (await page.request.get('/api/projects/big-board/board')).json();
  const moved = board.cards.find((c: { id: string }) => c.id === mover.id);
  expect(moved.column_id).toBe(ready!.id);
  const order = board.cards
    .filter((c: { column_id: string }) => c.column_id === ready!.id)
    .map((c: { title: string }) => c.title);
  expect(order.indexOf('Wandernde Karte')).toBeGreaterThan(0);
  expect(order.indexOf('Wandernde Karte')).toBeLessThan(10);
  expect(order).toHaveLength(121);

  await page.reload();
  await target.getByRole('button', { name: /Weitere 50 anzeigen/ }).click();
  await expect(target.getByRole('listitem')).toHaveCount(100);
  await expect(target.getByRole('status')).toHaveText('100 von 121 Karten angezeigt');
  await target.getByRole('button', { name: /Weitere 21 anzeigen \(21 übrig\)/ }).click();
  await expect(target.getByRole('listitem')).toHaveCount(121);
  await expect(target.getByRole('button', { name: /anzeigen/ })).toHaveCount(0);
});
