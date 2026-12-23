/**
 * SY-10b: status of a link with its runs, conflict list with "ours" next to "external", resolving, and the origin
 * hint on cards. Works with the in-memory fake connector (`RUNLANE_E2E_FAKE_SYNC=1`); the fake external system is
 * changed from outside through the test-only route `POST /api/test/sync-fake/change`.
 */
import { expect, test, type Page } from '@playwright/test';
import { scanA11y } from './support/a11y.ts';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

async function clean(page: Page, label: string) {
  expect(await scanA11y(page), label).toEqual([]);
}

async function json<T>(response: Awaited<ReturnType<Page['request']['get']>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
}

test('conflict between local and external change: shown live, compared, resolved; origin on the card', async ({
  page,
}) => {
  // Source (with an invented access connection like in sync-sources), discovery, one board into a new project.
  const connection = await json<{ connection: { id: string } }>(
    await page.request.post('/api/connections', {
      data: {
        type: 'github',
        name: 'Konflikt-Zugang',
        config: {},
        secret: 'fake-sync-token-0987654321',
      },
    }),
  );
  const { source } = await json<{ source: { id: string } }>(
    await page.request.post('/api/sync/sources', {
      data: {
        connector: 'fake',
        name: 'Konflikt-System',
        config: { pageSize: 50 },
        connection_id: connection.connection.id,
      },
    }),
  );
  await json(await page.request.post(`/api/sync/sources/${source.id}/discover`));
  let boardId = '';
  await expect
    .poll(async () => {
      const { boards } = await json<{ boards: { id: string; name: string }[] }>(
        await page.request.get(`/api/sync/sources/${source.id}/boards`),
      );
      boardId = boards.find((b) => b.name === 'Fake Beta')?.id ?? '';
      return boardId;
    })
    .not.toBe('');
  const linked = await json<{
    links: { link: { id: string }; project: { id: string; slug: string } }[];
  }>(
    await page.request.post(`/api/sync/sources/${source.id}/boards/link`, {
      data: {
        boards: [{ board_id: boardId, create: { name: 'Konfliktprojekt' }, profile: 'standard' }],
      },
    }),
  );
  const { link, project } = linked.links[0]!;

  // The original gets a link before the first run.
  await json(
    await page.request.post('/api/test/sync-fake/change', {
      data: {
        board: 'Fake Beta',
        title: 'Beta eins',
        fields: { url: 'https://example.org/original/beta-eins' },
      },
    }),
  );
  await json(await page.request.post(`/api/projects/${project.id}/sync-links/${link.id}/run`));
  await page.goto(`/projects/${project.slug}`);
  const tile = page.getByRole('button', { name: /Beta eins/ });
  await expect(tile).toBeVisible({ timeout: 30_000 });
  await expect(tile).toContainText('aus Konflikt-System');

  // Open the dialog first: the conflict must appear through the live event, without reloading.
  await page.getByRole('button', { name: /Synchronisierung/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Synchronisierung' });
  const item = dialog.getByRole('listitem', { name: 'Fake Beta' });
  await expect(item).toContainText('Zustand: Aktiv');
  await expect(item.getByRole('list', { name: 'Letzte Läufe' })).toContainText('Abruf');
  await expect(dialog.getByText('Keine offenen Konflikte.')).toBeVisible();

  // Local change in Runlane and, from outside, a different change of the same field.
  const cards = await json<{ cards: { id: string; ref: string; title: string }[] }>(
    await page.request.get(`/api/projects/${project.id}/cards`),
  );
  const card = cards.cards.find((c) => c.title === 'Beta eins')!;
  await json(
    await page.request.patch(`/api/cards/${card.id}`, { data: { title: 'Lokal geändert' } }),
  );
  await json(
    await page.request.post('/api/test/sync-fake/change', {
      data: { board: 'Fake Beta', title: 'Beta eins', fields: { title: 'Extern <b>geändert</b>' } },
    }),
  );
  await json(await page.request.post(`/api/projects/${project.id}/sync-links/${link.id}/run`));

  const list = dialog.getByRole('region', { name: 'Offene Konflikte' });
  await expect(list.getByRole('heading', { name: /Lokal geändert/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(item).toContainText('1 offener Konflikt');
  await expect(item.getByRole('list', { name: 'Letzte Läufe' })).toContainText('Konflikte 1');
  // Both current values, the external one as plain text (no markup).
  await expect(list.getByText('Lokal geändert', { exact: true }).last()).toBeVisible();
  await expect(list.getByText('Extern <b>geändert</b>', { exact: true })).toBeVisible();
  expect(await list.locator('b').count()).toBe(0);
  await clean(page, 'conflict list');

  // Resolve for the external side after a confirmation.
  await list.getByRole('button', { name: 'Externe Version übernehmen' }).click();
  const confirm = page.locator('dialog[open]').last();
  await expect(confirm).toContainText('überschrieben');
  await confirm.getByRole('button', { name: 'Externe Version übernehmen' }).click();
  await expect(list.getByRole('status').filter({ hasText: 'Konflikt gelöst' })).toBeVisible();
  await expect(list.getByText('Keine offenen Konflikte.')).toBeVisible();
  await expect(dialog.getByText('1 offener Konflikt')).toHaveCount(0);

  // The card holds the external value; origin hint with a safe link to the original.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Extern <b>geändert<\/b>/ }).click();
  const panel = page.getByRole('dialog').last();
  await expect(panel).toContainText('aus Konflikt-System · Fake Beta');
  const original = panel.getByRole('link', { name: /Original öffnen/ });
  await expect(original).toHaveAttribute('href', 'https://example.org/original/beta-eins');
  await expect(original).toHaveAttribute('target', '_blank');
  await expect(original).toHaveAttribute('rel', 'noopener noreferrer');
  await clean(page, 'card with origin');

  // Cleanup: the source (cards stay).
  expect((await page.request.delete(`/api/sync/sources/${source.id}`)).status()).toBe(204);
  expect((await page.request.delete(`/api/connections/${connection.connection.id}`)).ok()).toBe(
    true,
  );
});
