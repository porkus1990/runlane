/** AP 1.2: the board on a phone (touch, swipeable columns, full-page task editor, all projects). */
import { devices, expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

const { defaultBrowserType: _chromium, ...phone } = devices['Pixel 7'];
test.use({ ...phone, storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

/** No part of the page may be wider than the screen; only the column strip scrolls. */
async function expectNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Long press, then drag with a finger; Playwright has no API for touch drags. */
async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: typeof from) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  await touch('touchStart', from);
  await page.waitForTimeout(400);
  for (let step = 1; step <= 10; step++) {
    await touch('touchMove', {
      x: from.x + ((to.x - from.x) * step) / 10,
      y: from.y + ((to.y - from.y) * step) / 10,
    });
    await page.waitForTimeout(30);
  }
  await touch('touchEnd');
}

test('create a project, add cards and drag one with the finger', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Neues Projekt' }).tap();
  const project = page.getByRole('dialog', { name: 'Neues Projekt' });
  await project.getByLabel('Name').fill('Handy');
  await project.getByRole('button', { name: 'Projekt anlegen' }).tap();
  await expect(column(page, 'Ideen')).toBeInViewport();
  await expectNoPageOverflow(page);

  await page.getByRole('button', { name: 'Karte in „Ideen“ anlegen' }).tap();
  const input = page.getByLabel('Titel der neuen Karte');
  for (const title of ['Erste Karte', 'Zweite Karte']) {
    await input.fill(title);
    await input.press('Enter');
    await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible();
  }
  await page.getByRole('heading', { name: 'Handy' }).tap();

  const second = page.getByRole('button', { name: /Zweite Karte/ });
  const from = (await second.boundingBox())!;
  const to = (await page.getByRole('button', { name: /Erste Karte/ }).boundingBox())!;
  await touchDrag(
    page,
    { x: from.x + 60, y: from.y + from.height / 2 },
    { x: to.x + 60, y: to.y + 5 },
  );
  await expect(column(page, 'Ideen').getByRole('listitem')).toHaveText([/Zweite/, /Erste/]);
  await page.reload();
  await expect(column(page, 'Ideen').getByRole('listitem')).toHaveText([/Zweite/, /Erste/]);
});

test('swipe to further columns and move a card in the task editor', async ({ page }) => {
  await page.goto('/projects/handy');
  await expect(column(page, 'Erledigt')).not.toBeInViewport();
  await column(page, 'Erledigt').scrollIntoViewIfNeeded();
  await expect(column(page, 'Erledigt')).toBeInViewport();
  await expectNoPageOverflow(page);

  await page.goto('/projects/handy/HANDY-1');
  const panel = page.locator('dialog.tk-drawer');
  await panel.getByLabel('Spalte').selectOption({ label: 'Erledigt' });
  await expectNoPageOverflow(page);
  await panel.getByRole('button', { name: 'Schließen', exact: true }).tap();
  await expect(column(page, 'Erledigt').getByRole('listitem')).toHaveText([/Erste Karte/]);
});

test('navigate the board, search and add in the visible column', async ({ page }) => {
  await page.goto('/projects/handy');
  await page.getByRole('button', { name: 'Hauptnavigation' }).tap();
  const menu = page.getByRole('dialog', { name: 'Hauptnavigation' });
  await expect(menu.getByRole('link', { name: 'Projekte' })).toBeVisible();
  await menu.getByRole('button', { name: 'Schließen' }).tap();
  await page.getByRole('button', { name: 'Nächste Spalte' }).tap();
  await expect(column(page, 'Bereit')).toBeInViewport({ ratio: 0.9 });
  await page.getByRole('button', { name: 'Neue Karte' }).tap();
  await expect(column(page, 'Bereit').getByLabel('Titel der neuen Karte')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByLabel('Spalte auswählen').selectOption({ index: 5 });
  await expect(column(page, 'Erledigt')).toBeInViewport({ ratio: 0.9 });
  await page.getByRole('button', { name: 'Suche ein- oder ausblenden' }).tap();
  await page.getByRole('searchbox').fill('Erste');
  await expect(column(page, 'Erledigt').getByRole('listitem')).toHaveCount(1);
  await expectNoPageOverflow(page);
});

test('all projects: one lane at a time, kept in the address, a ticket dropped on a tab', async ({
  page,
}) => {
  await page.goto('/board?only=handy');
  const tabs = page.getByRole('group', { name: 'Board' });
  const tab = (name: string) => tabs.getByRole('button', { name: new RegExp('^' + name) });
  // Nothing needs the owner here: the open cards come first.
  await expect(tab('Offen')).toHaveAttribute('aria-pressed', 'true');
  await expect(tab('Erledigt')).toContainText('1');
  await expect(page.locator('[data-lane]')).toHaveCount(1);
  await expectNoPageOverflow(page);

  await tab('Erledigt').tap();
  await expect(page).toHaveURL(/lane=done/);
  await expect(page.locator('[data-lane=done] .ticket')).toHaveText([/Erste Karte/]);
  await page.reload();
  await expect(tab('Erledigt')).toHaveAttribute('aria-pressed', 'true');

  // Closing a ticket returns to the same lane.
  await page.locator('.ticket', { hasText: 'Erste Karte' }).tap();
  await page.locator('dialog.tk-drawer .tk-close').tap();
  await expect(tab('Erledigt')).toHaveAttribute('aria-pressed', 'true');

  await tab('Offen').tap();
  const from = (await page.locator('.ticket', { hasText: 'Zweite Karte' }).boundingBox())!;
  const to = (await tab('Erledigt').boundingBox())!;
  await touchDrag(
    page,
    { x: from.x + 60, y: from.y + from.height / 2 },
    { x: to.x + to.width / 2, y: to.y + to.height / 2 },
  );
  await expect(tab('Erledigt')).toContainText('2');
});

test('all projects: what needs you is the lane to start with', async ({ page }) => {
  const post = async (path: string, data: object) => {
    const response = await page.request.post('/api' + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await post('/projects', { slug: 'handy-frage', name: 'Handyfrage' });
  await post('/projects/handy-frage/repos', {
    provider: 'local',
    name: 'handy-frage',
    local_path: createRepo('handy-frage'),
  });
  const script = { steps: [{ ask: 'Weiter so?' }] };
  await post('/projects/handy-frage/cards', {
    column_id: columns[0].id,
    title: 'Fragt nach',
    body: `Text\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });
  const board = await (await page.request.get('/api/projects/handy-frage/board')).json();
  const { run } = await post(`/cards/${board.cards[0].ref}/runs`, {});

  await page.goto('/board?only=handy-frage');
  const attention = page.getByRole('button', { name: /^Braucht dich/ });
  await expect(attention).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-lane=attention] .ticket')).toHaveText([/Fragt nach/]);
  await post(`/runs/${run.id}/cancel`, {});
});
