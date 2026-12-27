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
        boards: [
          {
            board_id: boardId,
            create: { name: 'Konfliktprojekt' },
            profile: 'standard',
            conflict_rule: 'manual',
          },
        ],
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

test('hints where Runlane leads: shown live, partly taken over, the rest left', async ({
  page,
}) => {
  const connection = await json<{ connection: { id: string } }>(
    await page.request.post('/api/connections', {
      data: {
        type: 'github',
        name: 'Hinweis-Zugang',
        config: {},
        secret: 'fake-sync-token-1234509876',
      },
    }),
  );
  const { source } = await json<{ source: { id: string } }>(
    await page.request.post('/api/sync/sources', {
      data: {
        connector: 'fake',
        name: 'Hinweis-System',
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
      boardId = boards.find((b) => b.name === 'Fake Alpha')?.id ?? '';
      return boardId;
    })
    .not.toBe('');
  // No rule given: Runlane leads by default.
  const linked = await json<{
    links: { link: { id: string }; project: { id: string; slug: string } }[];
  }>(
    await page.request.post(`/api/sync/sources/${source.id}/boards/link`, {
      data: {
        boards: [{ board_id: boardId, create: { name: 'Hinweisprojekt' }, profile: 'standard' }],
      },
    }),
  );
  const { link, project } = linked.links[0]!;
  const run = async () =>
    json(await page.request.post(`/api/projects/${project.id}/sync-links/${link.id}/run`));
  const change = async (title: string, next: string) =>
    json(
      await page.request.post('/api/test/sync-fake/change', {
        data: { board: 'Fake Alpha', title, fields: { title: next } },
      }),
    );
  await run();
  await page.goto(`/projects/${project.slug}`);
  await page.getByRole('button', { name: /Alpha eins/ }).click();
  const panel = page.getByRole('dialog').last();
  await expect(panel).toContainText('aus Hinweis-System');

  // The hint appears on the open card without reloading; the card itself stays as it is.
  await change('Alpha eins', 'Alpha eins <b>neu</b>');
  await run();
  const hints = panel.getByRole('region', { name: 'Neues aus Hinweis-System' });
  await expect(hints).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText('Neues aus der Quelle');
  await expect(hints.getByText('Alpha eins <b>neu</b>', { exact: true })).toBeVisible();
  expect(await hints.locator('b').count()).toBe(0);
  const title = hints.getByRole('checkbox', { name: 'Titel' });
  await expect(title).toBeChecked();
  await title.uncheck();
  await expect(hints.getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
  await title.check();
  await clean(page, 'card with hints');

  // Taking over acts at once, without a confirmation.
  await hints.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Übernommen: Titel.' })).toBeFocused();
  await expect(hints).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /Alpha eins <b>neu<\/b>/ })).toBeVisible();

  // Leaving keeps the card value.
  await change('Alpha zwei', 'Alpha zwei anders');
  await run();
  const tile = page.getByRole('button', { name: /Alpha zwei/ });
  await expect(tile).toContainText('Neues aus der Quelle', { timeout: 30_000 });
  await tile.click();
  await hints.getByRole('button', { name: 'Lassen' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Gelassen: Titel.' })).toBeVisible();
  await expect(hints).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(tile).toBeVisible();
  await expect(tile).not.toContainText('Neues aus der Quelle');

  // The fake system is shared with the other specs: put the titles back.
  await change('Alpha eins <b>neu</b>', 'Alpha eins');
  await change('Alpha zwei anders', 'Alpha zwei');

  expect((await page.request.delete(`/api/sync/sources/${source.id}`)).status()).toBe(204);
  expect((await page.request.delete(`/api/connections/${connection.connection.id}`)).ok()).toBe(
    true,
  );
});

test('own change next to a hint, leave, unsent column and the count on a phone', async ({
  page,
}) => {
  const connection = await json<{ connection: { id: string } }>(
    await page.request.post('/api/connections', {
      data: {
        type: 'github',
        name: 'Rueckweg-Zugang',
        config: {},
        secret: 'fake-sync-token-5555555555',
      },
    }),
  );
  const { source } = await json<{ source: { id: string } }>(
    await page.request.post('/api/sync/sources', {
      data: {
        connector: 'fake',
        name: 'Rueckweg-System',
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
      boardId = boards.find((b) => b.name === 'Fake Gamma')?.id ?? '';
      return boardId;
    })
    .not.toBe('');
  const linked = await json<{
    links: { link: { id: string }; project: { id: string; slug: string } }[];
  }>(
    await page.request.post(`/api/sync/sources/${source.id}/boards/link`, {
      data: {
        boards: [
          {
            board_id: boardId,
            create: { name: 'Rueckwegprojekt' },
            direction: 'two_way',
            profile: 'standard',
          },
        ],
      },
    }),
  );
  const { link, project } = linked.links[0]!;
  // The fake profile writes nothing back; allow title and status for this link.
  await json(
    await page.request.patch(`/api/projects/${project.id}/sync-links/${link.id}`, {
      data: {
        mapping: {
          status_field: 'status',
          statuses: [{ external: 'open', target: { role: 'todo' } }],
          fields: [{ external: 'title', target: { field: 'title' } }],
          writable: ['title', 'status'],
          protected: ['created_by'],
        },
      },
    }),
  );
  const run = async () =>
    json(await page.request.post(`/api/projects/${project.id}/sync-links/${link.id}/run`));
  const change = async (title: string, next: string) =>
    json(
      await page.request.post('/api/test/sync-fake/change', {
        data: { board: 'Fake Gamma', title, fields: { title: next } },
      }),
    );
  await run();
  await page.goto(`/projects/${project.slug}`);
  await expect(page.getByRole('button', { name: /Gamma eins/ })).toBeVisible({ timeout: 30_000 });
  const { cards } = await json<{ cards: { id: string; title: string }[] }>(
    await page.request.get(`/api/projects/${project.id}/cards`),
  );
  const card = cards.find((c) => c.title === 'Gamma eins')!;

  // Both sides change the title: nothing is preselected, "Lassen" keeps the own value.
  await json(
    await page.request.patch(`/api/cards/${card.id}`, { data: { title: 'Gamma eins eigen' } }),
  );
  await change('Gamma eins', 'Gamma eins fremd');
  await run();
  await page.getByRole('button', { name: /Gamma eins eigen/ }).click();
  const panel = page.getByRole('dialog').last();
  const hints = panel.getByRole('region', { name: 'Neues aus Rueckweg-System' });
  await expect(hints).toContainText('Du hast das hier auch geändert', { timeout: 30_000 });
  await expect(hints.getByRole('checkbox', { name: 'Titel' })).not.toBeChecked();
  await expect(hints.getByRole('button', { name: 'Lassen' })).toBeDisabled();
  await hints.getByRole('checkbox', { name: 'Titel' }).check();
  await clean(page, 'own change');
  await hints.getByRole('button', { name: 'Lassen' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'Gelassen: Titel.' })).toBeVisible();
  await expect(hints).toHaveCount(0);
  await page.keyboard.press('Escape');

  // A column the source does not know: said on the card and on its tile.
  const board = await json<{ columns: { id: string; role: string }[] }>(
    await page.request.get(`/api/projects/${project.id}/board`),
  );
  await json(
    await page.request.post(`/api/cards/${card.id}/move`, {
      data: { column_id: board.columns.find((c) => c.role === 'review')!.id },
    }),
  );
  // No run is started by hand: the move itself lets the sync look.
  const tile = page.getByRole('button', { name: /Gamma eins eigen/ });
  await expect(tile).toContainText('Nicht gemeldet', { timeout: 30_000 });
  await tile.click();
  await expect(
    panel.getByRole('region', { name: 'Nicht an Rueckweg-System gemeldet' }),
  ).toContainText('Die Quelle kennt diese Spalte nicht.');
  await clean(page, 'unsent change');
  await page.keyboard.press('Escape');

  // Phone: the count is next to the project name, without opening the menu.
  await page.setViewportSize({ width: 390, height: 844 });
  const count = page.getByRole('button', { name: /Synchronisierung:.*nicht gemeldet/ });
  await expect(count).toBeVisible();
  await count.click();
  await expect(page.getByRole('dialog', { name: 'Synchronisierung' })).toBeVisible();

  // A link that only brings in offers the way back in the dialog.
  await json(
    await page.request.patch(`/api/projects/${project.id}/sync-links/${link.id}`, {
      data: { direction: 'import' },
    }),
  );
  // A change made while the link only reads stays here ...
  await json(
    await page.request.patch(`/api/cards/${card.id}`, { data: { title: 'Gamma eins später' } }),
  );
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.reload();
  await page
    .getByRole('button', { name: /Synchronisierung/ })
    .first()
    .click();
  const enable = page.getByRole('button', { name: 'Rückmeldung einschalten: Fake Gamma' });
  await expect(page.getByRole('dialog', { name: 'Synchronisierung' })).toContainText(
    'alle bisherigen Abweichungen an die Quelle gesendet',
  );
  await enable.click();
  await expect(enable).toHaveCount(0);

  // ... and reaches the source after turning the way back on, without anything else to do. The test route finds
  // the item by its title, so it only answers once the new one has arrived.
  await expect
    .poll(
      async () =>
        (
          await page.request.post('/api/test/sync-fake/change', {
            data: { board: 'Fake Gamma', title: 'Gamma eins später', fields: {} },
          })
        ).status(),
      { timeout: 30_000 },
    )
    .toBe(200);

  await change('Gamma eins später', 'Gamma eins');
  expect((await page.request.delete(`/api/sync/sources/${source.id}`)).status()).toBe(204);
  expect((await page.request.delete(`/api/connections/${connection.connection.id}`)).ok()).toBe(
    true,
  );
});
