/** Without network: a banner says so, changes wait, and each of them arrives exactly once. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { owner, signedIn } from './support/owner.ts';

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

test('a comment that had arrived is not offered again after a reload', async ({ page }) => {
  test.setTimeout(60_000);
  const { ref, bodies } = await seed(page, 'nochmal');
  await page.goto('/projects/nochmal/' + ref);
  const panel = page.locator('dialog.tk-drawer');
  const field = panel.getByLabel('Kommentar schreiben');
  let down = true;
  let posted = false;
  await page.route(`**/api/cards/${ref}/comments`, async (route) => {
    const post = route.request().method() === 'POST';
    // The look at the card works until the comment went out; from then on nothing gets through.
    if (!down || (!post && !posted)) return route.fallback();
    if (post) {
      posted = true;
      await route.fetch();
    }
    await route.abort();
  });
  await field.fill('Zweiter Versuch');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  expect(posted).toBe(true);
  await expect(field).toHaveValue('Zweiter Versuch');

  down = false;
  await page.reload();
  // The card shows that it had arrived, so the text is not offered again.
  await expect(panel.getByText('Zweiter Versuch')).toBeVisible();
  await expect(field).toHaveValue('');
  await expect(notSent(page)).toHaveCount(0);
  expect(await kept(page)).toEqual([]);
  expect(await bodies()).toEqual(['Zweiter Versuch']);
});

const commentField = (page: Page) => page.locator('dialog.tk-drawer #card-message');
const sendButton = (page: Page) =>
  page.locator('dialog.tk-drawer').getByRole('button', { name: 'Senden' });
const notSent = (page: Page) => page.locator('dialog.tk-drawer').getByText('Noch nicht gesendet');
const kept = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('runlane:unsent:')));
/** Submits a comment that never reaches the server. */
async function sendIntoTheVoid(page: Page, ref: string, text: string) {
  await page.route(`**/api/cards/${ref}/comments`, (route) => route.abort());
  await commentField(page).fill(text);
  await sendButton(page).click();
  await expect(page.locator('dialog.tk-drawer').getByRole('alert')).toBeVisible();
  await page.unroute(`**/api/cards/${ref}/comments`);
}

test('an unsent comment survives a closed tab and is sent once, by hand', async ({
  context,
  page,
}) => {
  const { ref, bodies } = await seed(page, 'zugemacht');
  await page.goto('/projects/zugemacht/' + ref);
  await expect(commentField(page)).toBeVisible();
  await context.setOffline(true);
  await commentField(page).fill('Bleibt erhalten');
  await sendButton(page).click();
  await expect(page.getByText('Wartet auf Verbindung')).toBeVisible();
  await page.close();
  await context.setOffline(false);

  const next = await context.newPage();
  await next.goto('/projects/zugemacht/' + ref);
  await expect(commentField(next)).toHaveValue('Bleibt erhalten');
  await expect(notSent(next)).toBeVisible();
  expect(await bodies()).toEqual([]);
  await sendButton(next).click();
  await expect(commentField(next)).toHaveValue('');
  await expect(notSent(next)).toHaveCount(0);
  expect(await bodies()).toEqual(['Bleibt erhalten']);
  expect(await kept(next)).toEqual([]);
});

test('a second tab does not double what the first one is still sending', async ({
  context,
  page,
}) => {
  const { ref, bodies } = await seed(page, 'doppelt');
  await page.goto('/projects/doppelt/' + ref);
  await page.route(`**/api/cards/${ref}/comments`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.continue();
  });
  await commentField(page).fill('Aus zwei Tabs');
  await sendButton(page).click();

  const second = await context.newPage();
  await second.goto('/projects/doppelt/' + ref);
  await expect(commentField(second)).toHaveValue('Aus zwei Tabs');
  await sendButton(second).click();
  await expect(commentField(second)).toHaveValue('', { timeout: 15_000 });
  await expect(commentField(page)).toHaveValue('');
  expect(await bodies()).toEqual(['Aus zwei Tabs']);
});

test('an emptied field and a clear refusal forget the unsent comment', async ({ page }) => {
  const { ref } = await seed(page, 'verworfen');
  await page.goto('/projects/verworfen/' + ref);
  await sendIntoTheVoid(page, ref, 'Doch nicht');
  expect(await kept(page)).toHaveLength(1);
  await commentField(page).fill('');
  expect(await kept(page)).toEqual([]);

  await page.route(`**/api/cards/${ref}/comments`, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 422,
          json: { error: { code: 'common.validation', message: 'Nein.' } },
        })
      : route.fallback(),
  );
  await commentField(page).fill('Abgelehnt');
  await sendButton(page).click();
  await expect(page.locator('dialog.tk-drawer').getByRole('alert')).toBeVisible();
  expect(await kept(page)).toEqual([]);
  await expect(commentField(page)).toHaveValue('Abgelehnt');
});

test('another account in the same browser never sees it', async ({ context, page }) => {
  const { ref } = await seed(page, 'fremd');
  const member = { email: 'zweite@example.org', password: 'synthetic-team-password' };
  const added = await page.request.post('/api/team', { data: { name: 'Zweite', ...member } });
  expect(added.ok(), await added.text()).toBe(true);
  const { columns, project } = await (await page.request.get('/api/projects/fremd/board')).json();
  expect(columns.length).toBeGreaterThan(0);
  const users = (await (await page.request.get('/api/team')).json()).members as {
    id: string;
    email: string;
  }[];
  const id = users.find((u) => u.email === member.email)!.id;
  const granted = await page.request.put(`/api/team/${id}/projects/${project.id}`, {
    data: { role: 'developer' },
  });
  expect(granted.ok(), await granted.text()).toBe(true);

  await page.goto('/projects/fremd/' + ref);
  await sendIntoTheVoid(page, ref, 'Nur für mich');

  // The session ends without a sign-out, then somebody else signs in.
  const signIn = async (data: { email: string; password: string }) => {
    await context.clearCookies();
    const response = await page.request.post('/api/auth/login', { data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await signIn(member);
  const changed = await page.request.post('/api/auth/password', {
    data: { current_password: member.password, new_password: 'synthetic-own-passphrase' },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  await page.reload();
  await expect(commentField(page)).toBeVisible();
  await expect(commentField(page)).toHaveValue('');
  await expect(notSent(page)).toHaveCount(0);

  await signIn(owner);
  await page.reload();
  await expect(commentField(page)).toHaveValue('Nur für mich');
  await expect(notSent(page)).toBeVisible();
});

test('signing out forgets the unsent comment', async ({ browser, page }) => {
  const { ref } = await seed(page, 'abmelden');
  // A session of its own: signing out must not end the one the other tests use.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const own = await context.newPage();
  const signIn = () =>
    own.request.post('/api/auth/login', {
      data: { email: owner.email, password: owner.password },
    });
  expect((await signIn()).ok()).toBe(true);
  await own.goto('/projects/abmelden/' + ref);
  await sendIntoTheVoid(own, ref, 'Geht mit mir');
  expect(await kept(own)).toHaveLength(1);
  await own.locator('dialog.tk-drawer .tk-close').click();
  await own
    .getByRole('button', { name: /Mein Arbeitsbereich|Testbesitzer/ })
    .first()
    .click();
  await own.getByRole('button', { name: 'Abmelden', exact: true }).click();
  await expect(own).toHaveURL(/\/login$/);
  expect(await kept(own)).toEqual([]);
  expect((await signIn()).ok()).toBe(true);
  await own.goto('/projects/abmelden/' + ref);
  await expect(commentField(own)).toBeVisible();
  await expect(commentField(own)).toHaveValue('');
  await context.close();
});
