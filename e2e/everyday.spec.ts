/** Small things of everyday use: states, filters, search, navigation and notices. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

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
