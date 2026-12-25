/** Selecting several cards and changing them at once: mouse, keyboard, phone and a second tab. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const board = (page: Page) => page.getByTestId('board-columns');
const boxes = (page: Page) => board(page).getByRole('checkbox');
const box = (page: Page, title: string) => boxes(page).filter({ hasText: title });
const bar = (page: Page) => page.getByRole('region', { name: 'Sammelaktion' });
const select = (page: Page) => page.getByRole('button', { name: 'Auswählen' });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: signedIn });
  const api = context.request;
  const made = await api.post('/api/projects', { data: { slug: 'sammel', name: 'Sammel' } });
  expect([201, 409]).toContain(made.status());
  const data = await (await api.get('/api/projects/sammel/board')).json();
  for (const title of ['Apfel ernten', 'Birne lagern', 'Kirsche pflücken']) {
    await api.post('/api/projects/sammel/cards', {
      data: { title, column_id: data.columns[0].id, labels: ['obst'] },
    });
  }
  await context.close();
});

test('only visible selected cards count; priority, then archive and undo, in two tabs', async ({
  page,
  context,
}) => {
  await page.goto('/projects/sammel');
  const other = await context.newPage();
  await other.goto('/projects/sammel');
  await expect(board(other).getByText('Apfel ernten')).toBeVisible();

  await select(page).click();
  await box(page, 'Apfel ernten').click();
  await box(page, 'Birne lagern').click();
  await expect(bar(page).getByText('2 Karten ausgewählt')).toBeVisible();

  await page.getByRole('searchbox', { name: 'Karten suchen' }).fill('Apfel');
  await expect(bar(page).getByText('1 Karte ausgewählt')).toBeVisible();
  await expect(bar(page).getByText(/1 weitere ist ausgeblendet/)).toBeVisible();
  await expect(bar(page).getByRole('button', { name: '1 Karte verschieben' })).toBeEnabled();
  await page.getByRole('searchbox', { name: 'Karten suchen' }).fill('');

  await bar(page).getByLabel('Aktion', { exact: true }).selectOption('priority');
  await bar(page).getByRole('button', { name: 'Bei 2 Karten setzen' }).click();
  await expect(bar(page).getByText('2 geändert, 0 übersprungen')).toBeVisible();
  await expect(box(page, 'Apfel ernten')).toContainText('Hoch');
  await expect(box(page, 'Apfel ernten')).toHaveAttribute('aria-checked', 'false');

  await bar(page).getByRole('button', { name: 'Alle 3 wählen' }).click();
  await bar(page).getByLabel('Aktion', { exact: true }).selectOption('archive');
  await bar(page).getByRole('button', { name: '3 Karten archivieren' }).click();
  await expect(boxes(page)).toHaveCount(0);
  await expect(board(other).getByRole('listitem')).toHaveCount(0);

  await bar(page).getByRole('button', { name: 'Rückgängig' }).click();
  await expect(bar(page).getByText('3 geändert, 0 übersprungen')).toBeVisible();
  await expect(boxes(page)).toHaveCount(3);
  await expect(board(other).getByRole('listitem')).toHaveCount(3);
});

test('keyboard only: select, move, leave with Escape and drag as before', async ({ page }) => {
  await page.goto('/projects/sammel');
  await select(page).press('Enter');
  await box(page, 'Apfel ernten').press('Space');
  await box(page, 'Birne lagern').press('Enter');
  await expect(box(page, 'Birne lagern')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await bar(page).getByLabel('Zielspalte').selectOption({ label: 'Umsetzung' });
  await expect(bar(page).getByText('Eine Sammelaktion startet keine Läufe.')).toBeVisible();
  await bar(page).getByRole('button', { name: '2 Karten verschieben' }).press('Enter');
  await expect(bar(page).getByText('2 geändert, 0 übersprungen')).toBeVisible();
  const running = page.getByRole('region', { name: 'Umsetzung', exact: true });
  await expect(running.getByRole('listitem')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(bar(page)).toHaveCount(0);
  await expect(boxes(page)).toHaveCount(0);

  // Dragging with the keyboard works again.
  await board(page)
    .getByRole('button', { name: /Kirsche pflücken/ })
    .first()
    .focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('status').filter({ hasText: 'SAMMEL-3' })).toBeAttached();
  await page.keyboard.press('Escape');
  for (const title of ['Apfel ernten', 'Birne lagern']) {
    const runs = await page.request.get(`/api/cards/SAMMEL-${title.startsWith('A') ? 1 : 2}/runs`);
    expect((await runs.json()).runs).toEqual([]);
  }
});

test('on a phone the bar fits and selects by touch', async ({ browser }) => {
  const context = await browser.newContext({
    storageState: signedIn,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const page = await context.newPage();
  await page.goto('/projects/sammel');
  await select(page).tap();
  await box(page, 'Kirsche pflücken').tap();
  await bar(page).getByLabel('Aktion', { exact: true }).selectOption('add_label');
  await bar(page).getByLabel('Label', { exact: true }).fill('spät');
  await bar(page).getByRole('button', { name: 'Zu 1 Karte hinzufügen' }).tap();
  await expect(box(page, 'Kirsche pflücken')).toContainText('spät');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  await context.close();
});

test('600 cards stay usable', async ({ page }) => {
  test.setTimeout(120_000);
  const api = page.request;
  await api.post('/api/projects', { data: { slug: 'viele', name: 'Viele' } });
  const data = await (await api.get('/api/projects/viele/board')).json();
  for (let i = 0; i < 600; i += 20) {
    await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        api.post('/api/projects/viele/cards', {
          data: { title: `Posten ${i + n}`, column_id: data.columns[0].id },
        }),
      ),
    );
  }
  await page.goto('/projects/viele');
  await select(page).click();
  await expect(boxes(page).first()).toBeVisible();
  let started = Date.now();
  await boxes(page).nth(3).click();
  await expect(boxes(page).nth(3)).toHaveAttribute('aria-checked', 'true');
  const toggle = Date.now() - started;
  started = Date.now();
  await bar(page).getByRole('button', { name: 'Alle 200 wählen' }).click();
  await expect(bar(page).getByText('200 Karten ausgewählt')).toBeVisible();
  // All of them are on the board, also those behind "show more".
  await expect(board(page).getByRole('checkbox', { checked: true })).toHaveCount(200);
  const all = Date.now() - started;
  started = Date.now();
  await bar(page).getByLabel('Aktion', { exact: true }).selectOption('archive');
  await bar(page).getByRole('button', { name: '200 Karten archivieren' }).click();
  await expect(bar(page).getByText('200 geändert, 0 übersprungen')).toBeVisible();
  const archived = Date.now() - started;
  console.log(`600 cards: toggle ${toggle} ms, select 200 ${all} ms, archive 200 ${archived} ms`);
  expect(toggle).toBeLessThan(2_000);
});
