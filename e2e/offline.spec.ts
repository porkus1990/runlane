/** Without network: a banner says so, changes wait, and each of them arrives exactly once. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const banner = (within: Page | Locator) => within.getByText(/Änderungen werden gesendet/);

async function seed(page: Page, slug: string) {
  const project = await page.request.post('/api/projects', {
    data: { slug, name: 'Funkloch ' + slug },
  });
  expect(project.ok()).toBe(true);
  const { columns } = (await project.json()) as { columns: { id: string }[] };
  const created = await page.request.post(`/api/projects/${slug}/cards`, {
    data: { title: 'Unterwegs ' + slug, column_id: columns[0]!.id },
  });
  expect(created.ok()).toBe(true);
  const listed = await (await page.request.get(`/api/projects/${slug}/board`)).json();
  const card = listed.cards[0] as { ref: string };
  const bodies = async () => {
    const response = await page.request.get(`/api/cards/${card.ref}/comments`);
    return ((await response.json()).comments as { body: string }[]).map((c) => c.body);
  };
  const role = async () => {
    const board = await (await page.request.get(`/api/projects/${slug}/board`)).json();
    const mine = board.cards.find((c: { ref: string }) => c.ref === card.ref);
    return board.columns.find((c: { id: string }) => c.id === mine.column_id).role as string;
  };
  return { ref: card.ref, bodies, role };
}

/** Whether leaving the page would ask first. */
const warnsBeforeLeaving = (page: Page) =>
  page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

test('a comment and a column change wait for the network and arrive once', async ({ page }) => {
  const { ref, bodies, role } = await seed(page, 'funkloch');
  await page.goto('/projects/funkloch/' + ref);
  const panel = page.locator('dialog.tk-drawer');
  const field = panel.getByLabel('Kommentar schreiben');
  await expect(field).toBeVisible();
  expect(await warnsBeforeLeaving(page)).toBe(false);

  await page.context().setOffline(true);
  // The panel covers the page, so it says it itself.
  await expect(banner(panel)).toBeVisible({ timeout: 2000 });
  await field.fill('Geschrieben im Tunnel');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await expect(panel.getByText('Wartet auf Verbindung')).toBeVisible();
  await expect(field).toHaveValue('Geschrieben im Tunnel');
  await expect(banner(panel)).toContainText('1 Änderung wartet');
  await panel.getByLabel('Spalte').selectOption({ label: 'Erledigt' });
  await expect(banner(panel)).toContainText('2 Änderungen warten');
  expect(await warnsBeforeLeaving(page)).toBe(true);

  // Closing and reopening the panel must not offer to send the same text a second time.
  await panel.locator('.tk-close').click();
  await page.getByRole('button', { name: /Unterwegs funkloch/ }).click();
  await expect(field).toHaveValue('Geschrieben im Tunnel');
  await expect(panel.getByRole('button', { name: 'Senden' })).toBeDisabled();

  await page.context().setOffline(false);
  await expect(banner(page)).toHaveCount(0);
  await expect(field).toHaveValue('');
  await expect.poll(role).toBe('done');
  expect(await bodies()).toEqual(['Geschrieben im Tunnel']);
  expect(await warnsBeforeLeaving(page)).toBe(false);
});

test('a comment whose answer got lost is not stored twice', async ({ page }) => {
  const { ref, bodies } = await seed(page, 'verloren');
  await page.goto('/projects/verloren/' + ref);
  const panel = page.locator('dialog.tk-drawer');
  const field = panel.getByLabel('Kommentar schreiben');
  let posts = 0;
  await page.route(`**/api/cards/${ref}/comments`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts += 1;
    // The server stores the comment, the browser never hears about it.
    await route.fetch();
    await route.abort();
  });
  await field.fill('Nur einmal bitte');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await expect(field).toHaveValue('', { timeout: 20_000 });
  expect(posts).toBe(1);
  expect(await bodies()).toEqual(['Nur einmal bitte']);
});

test('sending again by hand after a failed check does not double it either', async ({ page }) => {
  test.setTimeout(60_000);
  const { ref, bodies } = await seed(page, 'nochmal');
  await page.goto('/projects/nochmal/' + ref);
  const panel = page.locator('dialog.tk-drawer');
  const field = panel.getByLabel('Kommentar schreiben');
  let down = true;
  await page.route(`**/api/cards/${ref}/comments`, async (route) => {
    if (!down) return route.fallback();
    if (route.request().method() === 'POST') await route.fetch();
    await route.abort();
  });
  await field.fill('Zweiter Versuch');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await expect(field).toHaveValue('Zweiter Versuch');

  down = false;
  await page.reload();
  await expect(field).toHaveValue('Zweiter Versuch');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await expect(field).toHaveValue('');
  expect(await bodies()).toEqual(['Zweiter Versuch']);
});
