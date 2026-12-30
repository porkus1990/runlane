import { measure } from './support/automation.ts';
import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn, hasTouch: true, viewport: { width: 1440, height: 960 } });
test.setTimeout(100000);

const fixture = (steps: unknown[] = []) => {
  const fence = String.fromCharCode(96).repeat(3);
  return (
    'Nur die lokalen Testdaten prüfen.\n\n' +
    fence +
    'runlane-fake\n' +
    JSON.stringify({
      steps,
      outcome: { result: { summary: 'Das Ergebnis liegt vor.', completed: true } },
    }) +
    '\n' +
    fence
  );
};

async function pilot(page: Page, slug: string) {
  const made = await page.request.post('/api/projects', {
    data: { name: 'Pilot ' + slug, slug, defaults: { executor: 'fake' } },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const { project, columns } = await made.json();
  const path = '/api/projects/' + slug + '/automation';
  const { policy } = await (await page.request.get(path)).json();
  const put = await page.request.put(path, {
    data: {
      ...policy,
      mode: 'pr',
      pickup: false,
      executor: 'fake',
      budget_usd: 2,
      max_children: 2,
    },
  });
  expect(put.ok(), await put.text()).toBe(true);
  const create = async (title: string, body: string, extra: object = {}) => {
    const created = await page.request.post('/api/projects/' + slug + '/cards', {
      data: {
        title,
        body,
        column_id: columns[0].id,
        kind: 'research',
        agent_config: { executor: 'fake' },
        ...extra,
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    return (await created.json()).card as { id: string; ref: string };
  };
  const detail = async (id: string) => (await page.request.get('/api/cards/' + id)).json();
  const runs = async (id: string) =>
    (await (await page.request.get('/api/cards/' + id + '/runs')).json()).runs;
  const order = async (id: string) =>
    (await (await page.request.get('/api/cards/' + id + '/automation')).json()).intent;
  return { project, create, detail, runs, order };
}

test('signed input stays a draft until assigned and an identical delivery creates no second task', async ({
  page,
}, info) => {
  const slug = 'quelle-local';
  const { project, detail, runs, order } = await pilot(page, slug);
  const hook = await page.request.post('/api/automation/webhooks', {
    data: { direction: 'inbound', project_id: project.id },
  });
  expect(hook.ok(), await hook.text()).toBe(true);
  const { endpoint, secret } = await hook.json();
  const data = JSON.stringify({
    version: 1,
    type: 'draft.requested',
    id: 'local:42',
    title: 'Quellen prüfen',
    body: fixture(),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature =
    'sha256=' +
    createHmac('sha256', secret)
      .update(timestamp + '.' + data)
      .digest('hex');
  const receive = async () => {
    const response = await page.request.post(new URL(endpoint.url, 'http://localhost').pathname, {
      data,
      headers: {
        'content-type': 'application/json',
        'x-runlane-timestamp': timestamp,
        'x-runlane-signature': signature,
      },
    });
    expect(response.status(), await response.text()).toBe(202);
    return response.json();
  };
  const initial = await receive();
  const id = initial.card_id;
  expect(await receive()).toMatchObject({ duplicate: true, card_id: id });
  expect(await runs(id)).toHaveLength(0);
  expect(await order(id)).toBeNull();
  const { card } = await detail(id);
  // Owner chooses a read-only task, with no board movement or run status updates.
  const patch = await page.request.patch('/api/cards/' + id, { data: { kind: 'research' } });
  expect(patch.ok(), await patch.text()).toBe(true);
  const finish = measure(page, info);
  await page.goto('/projects/' + slug + '/' + card.ref);
  await page.getByRole('button', { name: 'Umsetzen lassen' }).press('Enter');
  await expect.poll(() => order(id), { timeout: 32000 }).toMatchObject({ state: 'done' });
  await expect(page.locator('dialog.tk-drawer .tk-bar .state-pill')).toHaveText('Erledigt', {
    timeout: 18000,
  });
  expect(await receive()).toMatchObject({ duplicate: true, card_id: id });
  expect(await runs(id)).toHaveLength(1);
  await finish(1);
});

test('scoped runner creates two required tasks plus an independent idea, parent closes only after both parts', async ({
  page,
}, info) => {
  const slug = 'aufteilung-local';
  const { create, detail, runs, order } = await pilot(page, slug);
  const required = ['Quellen prüfen', 'Angaben prüfen'];
  const parent = await create(
    'Bericht erstellen',
    fixture([
      ...required.map((title) => ({ part: { title, required: true } })),
      { part: { title: 'Spätere Idee', required: false } },
    ]),
  );
  const finish = measure(page, info);
  await page.goto('/projects/' + slug + '/' + parent.ref);
  await page.getByRole('button', { name: 'Umsetzen lassen' }).click();
  await expect.poll(() => order(parent.id), { timeout: 42000 }).toMatchObject({ state: 'done' });
  const { follow_ups: parts } = await detail(parent.id);
  expect(parts.map((part: { title: string }) => part.title).sort()).toEqual([...required].sort());
  for (const part of parts) {
    expect(await order(part.id)).toMatchObject({ parent_id: parent.id, state: 'done' });
    expect(await runs(part.id)).toHaveLength(1);
  }
  const aside = (await detail(slug.toUpperCase() + '-4')).card;
  expect(aside.title).toBe('Spätere Idee');
  expect(await order(aside.id)).toBeNull();
  expect(await runs(aside.id)).toHaveLength(0);
  await expect(page.getByText(/Teilaufgaben · 2 von 2 erledigt/)).toBeVisible({ timeout: 18000 });
  await finish(1);
});

test('assigning a series requires a separate confirmation and leaves future occurrences dormant', async ({
  page,
}, info) => {
  const slug = 'serie-local';
  const { create, runs, order } = await pilot(page, slug);
  const today = new Date();
  const card = await create('Wöchentliche Prüfung', fixture(), {
    schedule: { cron: '0 8 * * ' + ((today.getUTCDay() + 2) % 7), tz: 'UTC', until: null },
  });
  const finish = measure(page, info);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tasks/' + slug + '/' + card.ref);
  await page.getByRole('button', { name: 'Serie beauftragen' }).tap();
  expect(await order(card.id)).toBeNull();
  await page
    .getByRole('dialog', { name: /Serie beauftragen/ })
    .getByRole('button', { name: 'Serie beauftragen' })
    .tap();
  await expect.poll(() => order(card.id)).toMatchObject({ state: 'waiting', series: true });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Auftrag widerrufen' })).toBeVisible();
  expect(await runs(card.id)).toHaveLength(0);
  await finish(2);
});

test('personal daily summaries and quiet hours survive reloading the mobile settings', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings');
  const mine = page
    .getByRole('region', { name: 'Benachrichtigungen' })
    .filter({ has: page.getByRole('button', { name: 'Auswahl speichern' }) });
  const daily = mine.getByLabel('Abgeschlossene Aufträge täglich zusammenfassen');
  await daily.check();
  await mine.getByLabel('Push-Nachrichten während der Ruhezeit zurückhalten').check();
  await mine.getByRole('combobox', { name: 'Beginn', exact: true }).selectOption('21');
  await mine.getByRole('button', { name: 'Auswahl speichern' }).tap();
  await expect(mine.getByText('Gespeichert.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(daily).toBeChecked();
  await expect(mine.getByRole('combobox', { name: 'Beginn', exact: true })).toHaveValue('21');
  await daily.uncheck();
  await mine.getByLabel('Push-Nachrichten während der Ruhezeit zurückhalten').uncheck();
  await mine.getByRole('button', { name: 'Auswahl speichern' }).tap();
  await expect(mine.getByText('Gespeichert.', { exact: true })).toBeVisible();
});

test('the board shortcut opens the active rule and an old preview cannot overwrite a newer policy', async ({
  page,
}) => {
  const slug = 'vorschau-konflikt';
  const { project } = await pilot(page, slug);
  const path = '/api/projects/' + project.id + '/automation';
  await page.goto('/projects/' + slug);
  const shortcut = page.getByRole('button', { name: 'Auftragsautomatik', exact: true });
  await expect(shortcut).toHaveCount(1);
  await shortcut.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Auftragsautomatik', exact: true });
  await expect(dialog.getByLabel('Automatik für dieses Projekt')).toHaveValue('pr');
  await dialog.getByLabel('Automatik für dieses Projekt').selectOption('auto');
  for (const name of [
    /Schreibgeschützte Plan- und Testschritte/,
    /Fehlende Angaben durch einen Agenten/,
    /Abschluss an das ursprüngliche Issue/,
  ]) {
    await expect(dialog.getByRole('checkbox', { name })).not.toBeChecked();
  }
  await dialog.getByRole('button', { name: 'Auswirkungen prüfen' }).click();
  const save = dialog.getByRole('button', { name: 'Regel bestätigen und speichern' });
  await expect(save).toBeVisible();
  const { policy } = await (await page.request.get(path)).json();
  const update = await page.request.put(path, { data: { ...policy, paused: true } });
  expect(update.ok(), await update.text()).toBe(true);
  await expect(save).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Aktuellen Stand übernehmen' }).click();
  await expect(dialog.getByLabel('Automatik für dieses Projekt')).toHaveValue('pr');
  await expect(
    dialog.getByRole('checkbox', { name: 'Neue Vergaben im Projekt pausieren' }),
  ).toBeChecked();
});
