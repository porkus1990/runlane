/** Typed text must survive failed saves, reloads, Escape and server trouble. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

async function seed(page: Page, slug: string, title = 'Eingaben behalten') {
  const project = await page.request.post('/api/projects', { data: { name: slug, slug } });
  const { columns } = await project.json();
  const created = await page.request.post('/api/projects/' + slug + '/cards', {
    data: { title, body: 'Alter Text', column_id: columns[0].id, kind: 'research' },
  });
  return (await created.json()).card as { id: string; ref: string };
}

const failPatch = (page: Page, ref: string, status: number) =>
  page.route('**/api/cards/' + ref, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status, json: { error: { code: 'common.internal', message: 'x' } } })
      : route.fallback(),
  );

async function editBody(page: Page, text: string) {
  const panel = page.locator('dialog.tk-drawer');
  await panel.getByRole('button', { name: 'Beschreibung bearbeiten' }).click();
  await panel.getByRole('textbox', { name: 'Beschreibung', exact: true }).fill(text);
  return panel;
}

for (const status of [409, 502]) {
  test(`a failed save (${status}) keeps the typed text, even after a reload`, async ({ page }) => {
    const card = await seed(page, 'keep' + status);
    await page.goto(`/projects/keep${status}/${card.ref}`);
    await failPatch(page, card.ref, status);
    const panel = await editBody(page, 'Neuer Text');
    const answered = page.waitForResponse((r) => r.request().method() === 'PATCH');
    await panel.getByRole('tab', { name: 'Aktivität' }).focus();
    await answered;
    await panel.getByRole('tab', { name: 'Übersicht' }).click();
    await expect(panel.getByText('Noch nicht gespeichert')).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Beschreibung', exact: true })).toHaveValue(
      'Neuer Text',
    );
    await page.reload();
    await expect(panel.getByText('Neuer Text')).toBeVisible();
    await page.unroute('**/api/cards/' + card.ref);
    await panel.getByRole('button', { name: 'Entwurf speichern' }).click();
    await expect(panel.getByText('Noch nicht gespeichert')).toHaveCount(0);
    const stored = await (await page.request.get('/api/cards/' + card.ref)).json();
    expect(stored.card.body).toBe('Neuer Text');
  });
}

test('comment text stays per card across reloads and failed sends', async ({ page }) => {
  const card = await seed(page, 'notes');
  await page.goto('/projects/notes/' + card.ref);
  const field = page.locator('dialog.tk-drawer').getByLabel('Kommentar schreiben');
  await field.fill('Halb fertiger Gedanke');
  await page.route('**/api/cards/*/comments', (route) => route.abort());
  await field.press('Control+Enter');
  await expect(page.locator('dialog.tk-drawer').getByRole('alert')).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue('Halb fertiger Gedanke');
  await page.unroute('**/api/cards/*/comments');
  await field.press('Control+Enter');
  await expect(field).toHaveValue('');
  await page.reload();
  await expect(field).toHaveValue('');
});

test('Escape and a click beside a dialog ask before dropping input', async ({ page }) => {
  await seed(page, 'asking');
  await page.goto('/projects/asking');
  await page.getByRole('button', { name: 'Neue Aufgabe' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Neue Aufgabe' });
  const question = page.getByRole('dialog', { name: 'Aktion bestätigen' });
  // Without input it closes at once.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Neue Aufgabe' }).first().click();
  await dialog.getByLabel('Titel').fill('Noch nicht angelegt');
  await page.keyboard.press('Escape');
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog.getByLabel('Titel')).toHaveValue('Noch nicht angelegt');
  await page.mouse.click(5, 5);
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Bestätigen' }).click();
  await expect(dialog).toHaveCount(0);
});

test('an error with loaded data shows a banner above the board, not an error page', async ({
  page,
}) => {
  const card = await seed(page, 'banner');
  await page.goto('/projects/banner');
  const tile = page.getByRole('button', { name: new RegExp(card.ref + '|Eingaben behalten') });
  await expect(tile.first()).toBeVisible();
  await page.route('**/api/projects/banner/board*', (route) =>
    route.fulfill({ status: 502, body: 'Bad gateway' }),
  );
  // Any change makes the board read again.
  await page.request.patch('/api/cards/' + card.ref, { data: { priority: 'hoch' } });
  await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 15_000 });
  await expect(tile.first()).toBeVisible();
});

test('a change made meanwhile is shown next to yours and can be merged', async ({ page }) => {
  const card = await seed(page, 'clash');
  await page.goto('/projects/clash/' + card.ref);
  const panel = await editBody(page, 'Mein Text');
  // An agent or the sync changes the same field while the text is being typed.
  await page.request.patch('/api/cards/' + card.ref, { data: { body: 'Text vom Agenten' } });
  await panel.getByRole('tab', { name: 'Aktivität' }).focus();
  const view = panel.getByRole('alert', { name: 'Beschreibung: gleichzeitig geändert' });
  await expect(view.getByRole('figure', { name: 'Deine Fassung' })).toContainText('Mein Text');
  await expect(view.getByRole('figure', { name: 'Aktueller Stand' })).toContainText(
    'Text vom Agenten',
  );
  await view.getByRole('button', { name: 'Zusammenführen' }).click();
  await view.getByLabel('Zusammengeführter Text').fill('Beides zusammen');
  await view.getByRole('button', { name: 'Zusammenführung speichern' }).click();
  await expect(view).toHaveCount(0);
  await expect(panel.getByText('Noch nicht gespeichert')).toHaveCount(0);
  const read = async () =>
    (await (await page.request.get('/api/cards/' + card.ref)).json()).card.body;
  await expect.poll(read).toBe('Beides zusammen');
});

test('a change of another field goes through without a question', async ({ page }) => {
  const card = await seed(page, 'apart');
  await page.goto('/projects/apart/' + card.ref);
  const panel = await editBody(page, 'Mein Text');
  await page.request.patch('/api/cards/' + card.ref, { data: { title: 'Neuer Titel' } });
  await panel.getByRole('tab', { name: 'Aktivität' }).focus();
  await expect
    .poll(async () => (await (await page.request.get('/api/cards/' + card.ref)).json()).card)
    .toMatchObject({ title: 'Neuer Titel', body: 'Mein Text' });
  await expect(panel.locator('.conflict')).toHaveCount(0);
});

test('a long title takes at most three lines on a tile and is complete in the card', async ({
  page,
}) => {
  const long = 'Eine sehr ausführliche Überschrift mit vielen Einzelheiten '.repeat(5).trim();
  const card = await seed(page, 'longtitle', long.slice(0, 299));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/projects/longtitle');
  const title = page.getByTestId('board-columns').getByTitle(long.slice(0, 299));
  const lines = await title.evaluate(
    (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
  );
  expect(lines).toBeLessThanOrEqual(3.1);
  await page.goto('/projects/longtitle/' + card.ref);
  await expect(page.locator('dialog.tk-drawer').getByLabel('Titel', { exact: true })).toHaveValue(
    long.slice(0, 299),
  );
});
