/** AP 1.2: projects, columns, cards, drag and drop and the task editor on the desktop. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const cardIn = (area: Locator, title: string) =>
  area.getByRole('listitem').filter({ hasText: title });

async function quickAdd(page: Page, title: string) {
  const input = page.getByLabel('Titel der neuen Karte');
  await input.fill(title);
  await input.press('Enter');
  await expect(cardIn(page.locator('body'), title)).toBeVisible();
}

test('create a project and get the standard columns', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Neues Projekt' }).click();
  await page.getByLabel('Name').fill('Büro Planung');
  await expect(page.getByLabel('Kürzel')).toHaveValue('buero-planung');
  await page.getByLabel('Kürzel').fill('buero');
  await page.getByRole('dialog').getByRole('button', { name: 'Projekt anlegen' }).click();

  await expect(page).toHaveURL(/\/projects\/buero$/);
  for (const name of ['Ideen', 'Bereit', 'Umsetzung', 'Wartet auf dich', 'Review', 'Erledigt']) {
    await expect(column(page, name)).toBeVisible();
  }
});

test('the six default columns fit on a 1440px screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/projects/buero');
  const strip = page.getByTestId('board-columns');
  await expect(strip.getByRole('region')).toHaveCount(6);
  expect(await strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('quick add with the plus button and with the key n', async ({ page }) => {
  await page.goto('/projects/buero');
  await page.getByRole('button', { name: 'Karte in „Bereit“ anlegen' }).click();
  await quickAdd(page, 'Angebot schreiben');
  await quickAdd(page, 'Rechnung prüfen');
  await page.keyboard.press('Escape');
  await expect(column(page, 'Bereit').getByRole('listitem')).toHaveCount(2);

  await page.getByRole('heading', { name: 'Büro Planung' }).click();
  await page.keyboard.press('n');
  await quickAdd(page, 'Neue Idee');
  await expect(cardIn(column(page, 'Ideen'), 'Neue Idee')).toBeVisible();
});

test('move a card with the keyboard and with the mouse, and it stays there', async ({ page }) => {
  await page.goto('/projects/buero');
  const card = page.getByRole('button', { name: /Angebot schreiben/ });
  await card.focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('status').filter({ hasText: 'BUERO-1' })).toContainText('BUERO-1');
  // The sensor listens for the next key only after a tick.
  await page.waitForTimeout(100);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const saved = page.waitForResponse((r) => r.url().endsWith('/move') && r.ok());
  await page.keyboard.press('Space');
  await saved;
  await expect(cardIn(column(page, 'Umsetzung'), 'Angebot schreiben')).toBeVisible();
  // Let the board settle after the save before the next drag starts.
  await page.waitForTimeout(500);

  const from = (await page.getByRole('button', { name: /Rechnung prüfen/ }).boundingBox())!;
  const to = (await column(page, 'Review').boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + 80, { steps: 15 });
  await page.mouse.up();
  await expect(cardIn(column(page, 'Review'), 'Rechnung prüfen')).toBeVisible();

  await page.reload();
  await expect(cardIn(column(page, 'Umsetzung'), 'Angebot schreiben')).toBeVisible();
  await expect(cardIn(column(page, 'Review'), 'Rechnung prüfen')).toBeVisible();
});

test('add, rename, reorder and delete columns including role and trigger', async ({ page }) => {
  await page.goto('/projects/buero');
  await page.getByRole('button', { name: '+ Spalte' }).click();
  await page.getByLabel('Name').fill('Ablage');
  await page.getByRole('button', { name: 'Spalte anlegen' }).click();
  await expect(column(page, 'Ablage')).toBeVisible();

  await page.getByRole('button', { name: 'Spalte „Ablage“ bearbeiten' }).click();
  await page.getByLabel('Name').fill('Archivkorb');
  await page.getByLabel('Rolle').selectOption('done');
  await page.getByLabel('Auslöser beim Betreten').selectOption('start_run');
  await page.getByLabel('Recherche').check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(
    column(page, 'Archivkorb').getByRole('img', { name: 'Startet einen Lauf' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Spalte „Archivkorb“ bearbeiten' }).click();
  await expect(page.getByLabel('Rolle')).toHaveValue('done');
  await expect(page.getByLabel('Recherche')).toBeChecked();
  await page.getByRole('button', { name: 'Nach links' }).click();
  await page.getByRole('button', { name: 'Schließen' }).click();
  const names = page.getByTestId('board-columns').getByRole('heading', { level: 2 });
  await expect(names).toHaveText([
    'Ideen',
    'Bereit',
    'Umsetzung',
    'Wartet auf dich',
    'Review',
    'Archivkorb',
    'Erledigt',
  ]);

  await page.getByRole('button', { name: 'Spalte „Archivkorb“ bearbeiten' }).click();
  await page.getByRole('button', { name: 'Spalte löschen' }).click();
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(column(page, 'Archivkorb')).toBeHidden();

  // A column with cards asks where they go.
  await page.getByRole('button', { name: 'Spalte „Review“ bearbeiten' }).click();
  await page.getByRole('button', { name: 'Spalte löschen' }).click();
  await page.getByLabel('Karten verschieben nach').selectOption({ label: 'Erledigt' });
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(cardIn(column(page, 'Erledigt'), 'Rechnung prüfen')).toBeVisible();
});

test('task editor with its own URL, fields, markdown, dependencies and comments', async ({
  page,
}) => {
  await page.goto('/projects/buero');
  await page.getByRole('button', { name: /Angebot schreiben/ }).click();
  await expect(page).toHaveURL(/\/projects\/buero\/BUERO-1$/);
  const panel = page.locator('dialog.tk-drawer');

  await panel.getByLabel('Titel', { exact: true }).fill('Angebot an Kunde schreiben');
  await panel.getByLabel('Titel', { exact: true }).press('Enter');
  await panel.getByRole('button', { name: 'Beschreibung bearbeiten' }).click();
  await panel.getByRole('textbox', { name: 'Beschreibung' }).fill('## Umfang\n\n- **zwei** Seiten');
  await panel.getByRole('button', { name: 'Vorschau' }).click();
  await expect(panel.getByRole('heading', { name: 'Umfang' })).toBeVisible();
  await panel.getByRole('button', { name: 'Akzeptanzkriterien bearbeiten' }).click();
  await panel.getByRole('textbox', { name: 'Akzeptanzkriterien' }).fill('- [ ] Preis genannt');
  await panel.getByRole('button', { name: 'Vorschau' }).click();
  await panel.getByLabel('Priorität').selectOption('hoch');
  await panel.getByLabel('Labels', { exact: true }).fill('kunde, angebot');
  await panel.getByLabel('Zuständig').selectOption('agent:default');

  await panel.getByText('Weitere Optionen', { exact: true }).click();
  await panel.getByText('Agent-Einstellungen').click();
  // `agent_config` is saved as a whole: wait for the server before the next setting builds on it.
  const modelSaved = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && !!r.request().postData()?.includes('"model":"auto"'),
  );
  await panel.getByLabel('Modell').selectOption('auto');
  await modelSaved;
  await expect(panel.getByLabel('Modell')).toHaveValue('auto');
  await panel.getByLabel('Freigabestufe').selectOption('plan');
  await panel.getByText('Zeitplan', { exact: true }).click();
  await panel.getByLabel('Ausführen').selectOption('cron');
  await panel.getByLabel('Cron-Ausdruck').fill('0 8 * * 1');
  await panel.getByRole('button', { name: 'Zeitplan speichern' }).click();
  await panel.getByText('Abhängigkeiten', { exact: true }).click();
  await panel.getByLabel('Wartet auf').selectOption({ label: 'BUERO-3 Neue Idee' });
  await expect(panel.getByRole('button', { name: /BUERO-3 .*offen/ })).toBeVisible();
  await panel.getByLabel('Kommentar schreiben').fill('Bitte bis Freitag.');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await expect(panel.getByLabel('Kommentar schreiben')).toHaveValue('');
  await expect(
    panel.getByRole('paragraph').filter({ hasText: 'Bitte bis Freitag.' }),
  ).toBeVisible();
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  await expect(panel.getByRole('region', { name: 'Läufe' })).toBeVisible();

  // Everything is stored: load the card URL directly.
  await page.reload();
  await expect(panel.getByLabel('Titel', { exact: true })).toHaveValue(
    'Angebot an Kunde schreiben',
  );
  await expect(panel.getByRole('heading', { name: 'Umfang' })).toBeVisible();
  await expect(panel.getByText('Preis genannt')).toBeVisible();
  await expect(panel.getByLabel('Priorität')).toHaveValue('hoch');
  await expect(panel.getByLabel('Labels', { exact: true })).toHaveValue('kunde, angebot');
  await panel.getByText('Agent-Einstellungen').click();
  await expect(panel.getByLabel('Modell')).toHaveValue('auto');
  await expect(panel.getByLabel('Freigabestufe')).toHaveValue('plan');
  await expect(panel.getByLabel('Cron-Ausdruck')).toHaveValue('0 8 * * 1');

  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/projects\/buero$/);
  await expect(page.getByRole('dialog', { name: 'BUERO-1' })).toBeHidden();
  await expect(cardIn(column(page, 'Umsetzung'), 'Wartet auf andere')).toBeVisible();
});

test('filter the board', async ({ page }) => {
  await page.goto('/projects/buero');
  const cards = page.getByTestId('board-columns').getByRole('listitem');
  await expect(cards).toHaveCount(3);
  await page.getByLabel('Karten suchen').fill('rechnung');
  await expect(cards).toHaveCount(1);
  await page.getByLabel('Karten suchen').fill('');

  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByLabel('Label').selectOption('kunde');
  await expect(cards).toHaveCount(1);
  await page.getByRole('button', { name: 'Zurücksetzen', exact: true }).click();
  await page.getByLabel('Nur von Agent').check();
  await expect(cards).toHaveCount(1);
  await page.getByLabel('Nur von Agent').uncheck();
  await page.getByLabel('Status').selectOption('done');
  await expect(page.getByTestId('board-columns').getByRole('region')).toHaveCount(1);
});

test('changes from elsewhere appear without reload', async ({ page }) => {
  await page.goto('/projects/buero');
  await expect(column(page, 'Ideen')).toBeVisible();
  const board = await (await page.request.get('/api/projects/buero/board')).json();
  const ideas = board.columns.find((c: { name: string }) => c.name === 'Ideen');
  // `page.request` shares the session of the page.
  const response = await page.request.post('/api/projects/buero/cards', {
    data: { column_id: ideas.id, title: 'Von außen angelegt' },
  });
  expect(response.ok()).toBe(true);
  await expect(cardIn(column(page, 'Ideen'), 'Von außen angelegt')).toBeVisible();
});
