/** Small things of everyday use: states, filters, search, navigation and notices. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const tile = (page: Page, title: string) =>
  page.getByTestId('board-columns').getByRole('listitem').filter({ hasText: title });

async function api(page: Page, method: 'post' | 'patch', path: string, data: object) {
  const response = await page.request[method](`/api${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function addCard(page: Page, title: string, more: object = {}): Promise<string> {
  const board = await (await page.request.get('/api/projects/alltag/board')).json();
  const { card } = await api(page, 'post', '/projects/alltag/cards', {
    title,
    column_id: board.columns[0].id,
    ...more,
  });
  return card.ref;
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: signedIn });
  const made = await context.request.post('/api/projects', {
    data: { slug: 'alltag', name: 'Alltag-Test' },
  });
  expect([201, 409]).toContain(made.status());
  await context.close();
});

test('a card with a cancelled run says so instead of "draft"', async ({ page }) => {
  const script = { steps: [{ sleep_ms: 60_000 }] };
  const ref = await addCard(page, 'Lange Recherche', {
    kind: 'research',
    body: `Warte.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });
  const { run } = await api(page, 'post', `/cards/${ref}/runs`, {});
  await page.goto('/projects/alltag');
  await expect(tile(page, 'Lange Recherche')).toContainText(/Läuft|Wird vorbereitet/);
  await api(page, 'post', `/runs/${run.id}/cancel`, {});
  await expect(tile(page, 'Lange Recherche')).toContainText('Abgebrochen');
  await expect(tile(page, 'Lange Recherche')).not.toContainText('Entwurf');
});

test('board filters stay in the address, count the matches and can be reset', async ({ page }) => {
  await addCard(page, 'Zwetschgen pflücken');
  await page.goto('/projects/alltag');
  await page.getByRole('searchbox', { name: 'Karten suchen' }).fill('Zwetschgen');
  await expect(page).toHaveURL(/[?&]q=Zwetschgen/);
  const first = page.locator('[data-column-id]').first();
  await expect(first).toContainText(/1 von \d+/);
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Karten suchen' })).toHaveValue('Zwetschgen');
  await expect(tile(page, 'Zwetschgen pflücken')).toBeVisible();

  // Opening and closing a card keeps the filter.
  await tile(page, 'Zwetschgen pflücken')
    .getByRole('button', { name: /Zwetschgen/ })
    .first()
    .click();
  await page.locator('.tk-close').click();
  await expect(page).toHaveURL(/\/projects\/alltag\?q=Zwetschgen/);

  await page.getByRole('searchbox', { name: 'Karten suchen' }).fill('zzzz-nichts');
  await expect(page.getByText('Keine Treffer.')).toBeVisible();
  await expect(first).toContainText(/0 von \d+/);
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(page).toHaveURL(/\/projects\/alltag$/);
  await expect(page.getByRole('searchbox', { name: 'Karten suchen' })).toHaveValue('');
});

test('the global search works with the arrow keys and finds comments', async ({ page }) => {
  const ref = await addCard(page, 'Brunnen reinigen');
  await api(page, 'post', `/cards/${ref}/comments`, {
    body: 'Dafür braucht es die Teleskopbürste.',
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Globale Suche' }).click();
  const box = page.getByRole('searchbox', { name: 'Globale Suche' });
  await box.fill('Teleskopbürste');
  const found = page.getByRole('link', { name: `Brunnen reinigen · ${ref}` });
  await expect(found).toBeVisible();
  await box.press('ArrowDown');
  await expect(found).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(box).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/tasks/alltag/${ref}$`));

  // Enter in the box opens the first result.
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Globale Suche' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await box.fill('Brunnen reinigen');
  await expect(found).toBeVisible();
  await box.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/tasks/alltag/${ref}$`));
});

test('an unknown run says "not found" and nothing about withdrawn access', async ({ page }) => {
  await page.goto('/runs/gibtesnicht');
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  // The live stream has been refused and probed by now.
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/Zugriff entzogen/)).toHaveCount(0);
});

test('"reset demo" only shows inside the demo, the demo stays in the account menu', async ({
  page,
}) => {
  await page.goto('/projects/alltag');
  await expect(page.getByRole('button', { name: 'Einstellungen' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Demo zurücksetzen' })).toHaveCount(0);
  await page.getByRole('button', { name: /Mein Arbeitsbereich/ }).click();
  await page.getByRole('link', { name: 'Demo ansehen' }).click();
  await expect(page).toHaveURL(/\/demo$/);
  await expect(page.getByRole('button', { name: 'Demo zurücksetzen' })).toBeVisible();
});

test('signed in, /login and /setup lead to the overview', async ({ page }) => {
  for (const path of ['/login', '/setup']) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: 'Globale Suche' })).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  }
});

test('the owner switches between active runs, history and runners', async ({ page }) => {
  await page.goto('/agents');
  const tabs = page.getByRole('navigation', { name: 'Agenten' });
  await expect(tabs.getByRole('link')).toHaveText(['Aktiv', 'Verlauf', 'Runner']);
  const current = tabs.locator('[aria-current="page"]');
  await expect(current).toHaveText(['Aktiv']);
  await tabs.getByRole('link', { name: 'Verlauf' }).click();
  await expect(current).toHaveText(['Verlauf']);
  await expect(page.getByRole('heading', { name: /Laufverlauf/ })).toBeVisible();
  await tabs.getByRole('link', { name: 'Runner' }).click();
  await expect(page.getByText('Eingebaut', { exact: false }).first()).toBeVisible();
  await tabs.getByRole('link', { name: 'Aktiv' }).click();
  await expect(page).toHaveURL(/\/agents$/);
});

test('a code run without any change says so on the card and on the run', async ({ page }) => {
  await api(page, 'post', '/projects/alltag/repos', {
    provider: 'local',
    name: 'alltag',
    local_path: createRepo('alltag'),
  });
  const ref = await addCard(page, 'Nichts zu tun', {
    body: 'Schau nur nach.',
    agent_config: { executor: 'fake' },
  });
  const { run } = await api(page, 'post', `/cards/${ref}/runs`, {});
  await page.goto(`/runs/${run.id}`);
  await expect(page.getByText(/Keine Änderungen: Der Lauf/)).toBeVisible();
  await page.goto(`/tasks/alltag/${ref}?edit=true`);
  await expect(page.getByText(/Keine Änderungen: Der Lauf/)).toBeVisible();
});
