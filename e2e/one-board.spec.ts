/** One board per project, one board across projects, one card view. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });

async function seed(page: Page, slug: string) {
  const post = async (path: string, data: object) => {
    const response = await page.request.post('/api/projects' + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await post('', { name: slug, slug });
  await post('/' + slug + '/repos', {
    provider: 'local',
    name: slug + '-web',
    local_path: createRepo(slug + '-web'),
  });
  const { card } = await post('/' + slug + '/cards', {
    column_id: columns[0].id,
    title: 'Ziehen ' + slug,
    body: 'Text',
    kind: 'research',
  });
  const role = async () => {
    const detail = await (await page.request.get('/api/cards/' + card.ref)).json();
    return columns.find((c: { id: string }) => c.id === detail.card.column_id).role;
  };
  return { card, columns, role };
}

test('old links lead to the project board and the card', async ({ page }) => {
  const { card } = await seed(page, 'links');
  await page.goto('/board?project=links');
  await expect(page).toHaveURL(/\/projects\/links$/);
  await page.goto(`/board?project=links&ticketProject=links&ticket=${card.ref}`);
  await expect(page).toHaveURL(new RegExp('/projects/links/' + card.ref + '$'));
  await expect(page.getByRole('dialog', { name: card.ref })).toBeVisible();
  await page.goto(`/tasks/links/${card.ref}?edit=true`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: card.ref })).toBeVisible();
  // The full page has the sections of the panel, including the repository of the card.
  await expect(main.locator('.tk-repo .tk-value')).toContainText('links-web');
  await expect(main.getByRole('tab', { name: 'Aktivität' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Link zum Ticket kopieren' })).toBeVisible();
});

test('all projects: filter, drag within the project, actions by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { card, role } = await seed(page, 'pull');
  await page.goto('/board');
  await expect(page.getByRole('heading', { name: 'Alle Projekte' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Titel oder Nummer suchen' }).fill('Ziehen pull');
  const ticket = page.getByRole('link', { name: new RegExp(card.ref) });
  await expect(page.locator('.ticket')).toHaveCount(1);
  const done = page.locator('[data-lane=done]');
  const from = (await ticket.boundingBox())!;
  const to = (await done.boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 40, { steps: 12 });
  await page.mouse.up();
  await expect.poll(role).toBe('done');
  await expect(done.getByRole('link', { name: new RegExp(card.ref) })).toBeVisible();
  await page.getByRole('button', { name: card.ref + ' · Schnellaktionen' }).press('Enter');
  const actions = page.getByRole('dialog', { name: 'Ziehen pull' });
  await actions.getByLabel('Spalte').selectOption({ label: 'Ideen' });
  await expect.poll(role).toBe('backlog');
});

test('a member with the right to edit can add a task, without rights nobody can', async ({
  page,
}) => {
  await seed(page, 'mitglied');
  let edit = true;
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.user.role = 'member';
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/projects', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const project of body.projects) project.permissions = edit ? { edit: true } : undefined;
    await route.fulfill({ response, json: body });
  });
  const add = page.locator('header').getByRole('button', { name: '+ Neue Aufgabe' });
  await page.goto('/board');
  await expect(add).toBeVisible();
  edit = false;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Alle Projekte' })).toBeVisible();
  await expect(page.locator('.ticket').first()).toBeVisible();
  await expect(add).toHaveCount(0);
});
