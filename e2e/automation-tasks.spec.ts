import { measure } from './support/automation.ts';
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn, hasTouch: true });
test.setTimeout(90000);

async function project(page: Page, slug: string) {
  const created = await page.request.post('/api/projects', {
    data: { name: 'Auftrag ' + slug, slug, defaults: { executor: 'fake' } },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { project, columns } = await created.json();
  const policyUrl = '/api/projects/' + project.id + '/automation';
  const card = async (title: string, depends_on: string[] = [], question?: string) => {
    const script = {
      steps: question ? [{ ask: question }] : [{ message: 'Prüfung' }],
      outcome: { result: { summary: 'Ergebnis', completed: true } },
    };
    const fence = String.fromCharCode(96).repeat(3);
    const response = await page.request.post('/api/projects/' + slug + '/cards', {
      data: {
        title,
        kind: 'research',
        column_id: columns[0].id,
        body: 'Recherche\n\n' + fence + 'runlane-fake\n' + JSON.stringify(script) + '\n' + fence,
        agent_config: { executor: 'fake' },
        depends_on,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).card as { id: string; ref: string };
  };
  return { policyUrl, card };
}

/** The one state of the open card, as its head shows it. */
const pill = (page: Page) => page.locator('dialog.tk-drawer .tk-bar .state-pill');
const footerButtons = (page: Page) => page.locator('dialog.tk-drawer .tk-footer [data-action]');

test('the owner previews a project policy and observes an existing task without launching it', async ({
  page,
}) => {
  const slug = 'vorschau';
  await page.setViewportSize({ width: 390, height: 844 });
  const { card, policyUrl } = await project(page, slug);
  const ticket = await card('Beobachten');
  await page.goto('/projects/' + slug);
  await page.getByRole('button', { name: 'Projektoptionen' }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Projekt-Einstellungen' });
  await dialog.getByText('Auftragsautomatik', { exact: true }).click();
  await dialog.getByLabel('Automatik für dieses Projekt').selectOption('observe');
  await dialog.getByRole('button', { name: 'Auswirkungen prüfen' }).click();
  await expect(
    dialog.getByRole('button', { name: 'Regel bestätigen und speichern' }),
  ).toBeVisible();
  expect((await (await page.request.get(policyUrl)).json()).policy.mode).toBe('off');
  await dialog.getByRole('button', { name: 'Regel bestätigen und speichern' }).click();
  await expect(dialog.getByText('Auftragsautomatik gespeichert.')).toBeVisible();
  expect((await (await page.request.get(policyUrl)).json()).intents).toEqual([]);
  await page.goto('/projects/' + slug + '/' + ticket.ref);
  await page.getByRole('button', { name: 'Ablauf prüfen' }).press('Enter');
  await expect(page.getByText('Vorschau ohne Ausführung')).toBeVisible();
  expect((await (await page.request.get('/api/cards/' + ticket.id + '/runs')).json()).runs).toEqual(
    [],
  );
});

test('one order waits through a project pause on mobile, then follows its predecessor without any board move', async ({
  page,
}, info) => {
  const slug = 'vorgaenger';
  await page.setViewportSize({ width: 1440, height: 960 });
  const { card, policyUrl } = await project(page, slug);
  const { policy } = await (await page.request.get(policyUrl)).json();
  const update = await page.request.put(policyUrl, {
    data: { ...policy, mode: 'pr', executor: 'fake', budget_usd: 2, pickup: false },
  });
  expect(update.ok(), await update.text()).toBe(true);
  const a = await card('Vorbereitung');
  const b = await card('Ergebnis prüfen', [a.id]);
  const finish = measure(page, info, 2);
  await page.goto('/projects/' + slug + '/' + b.ref);
  await page.getByRole('button', { name: 'Umsetzen lassen' }).click();
  await expect(pill(page)).toHaveText('Wartet auf ' + a.ref);
  await expect(footerButtons(page)).toHaveText(['Stoppen']);
  // Pausing is a setting of the project; the open card follows it without a reload.
  const pause = async (paused: boolean) => {
    const current = (await (await page.request.get(policyUrl)).json()).policy;
    const saved = await page.request.put(policyUrl, { data: { ...current, paused } });
    expect(saved.ok(), await saved.text()).toBe(true);
  };
  await pause(true);
  await expect(pill(page)).toHaveText('Pausiert');
  await expect(footerButtons(page)).toHaveText(['Stoppen']);
  await page.evaluate(() => localStorage.setItem('runlane.language', 'en'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tasks/' + slug + '/' + b.ref);
  // The full page has no drawer; the card's own section and footer carry the same state.
  const onPage = page.getByRole('region', { name: 'Task automation' }).locator('.state-pill');
  const actions = page.locator('.tk-footer [data-action]');
  await expect(onPage).toHaveText('Paused');
  await expect(actions).toHaveText(['Stop']);
  await pause(false);
  await expect(onPage).toHaveText('Waiting for ' + a.ref);
  await page.evaluate(() => localStorage.setItem('runlane.language', 'de'));
  await page.goto('/projects/' + slug + '/' + a.ref);
  await page.getByRole('button', { name: 'Umsetzen lassen' }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/cards/' + b.id + '/automation')).json()).intent,
      { timeout: 24000 },
    )
    .toMatchObject({ state: 'done' });
  expect((await (await page.request.get('/api/cards/' + b.id + '/runs')).json()).runs).toHaveLength(
    1,
  );
  await finish(2);
});

test('a human question stays in the ticket and resumes the same run exactly once', async ({
  page,
}, info) => {
  const slug = 'rueckfrage';
  const { card, policyUrl } = await project(page, slug);
  const { policy } = await (await page.request.get(policyUrl)).json();
  const update = await page.request.put(policyUrl, {
    data: { ...policy, mode: 'pr', executor: 'fake', budget_usd: 2, pickup: false },
  });
  expect(update.ok(), await update.text()).toBe(true);
  const ticket = await card('Kriterien prüfen', [], 'Auch Bedienbarkeit prüfen?');
  const finish = measure(page, info);
  await page.goto('/projects/' + slug + '/' + ticket.ref);
  await page.getByRole('button', { name: 'Umsetzen lassen' }).click();
  const question = page.getByRole('region', { name: 'Rückfrage des Agenten' });
  await expect(question).toContainText('Auch Bedienbarkeit prüfen?', { timeout: 20000 });
  await expect(pill(page)).toHaveText('Frage an dich');
  await page.locator('dialog.tk-drawer .tk-footer [data-action="answer"]').click();
  const field = page.getByLabel('Rückfrage beantworten');
  await expect(field).toBeFocused();
  await field.fill('Ja, bitte.');
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(pill(page)).toHaveText('Erledigt', { timeout: 24000 });
  expect(
    (await (await page.request.get('/api/cards/' + ticket.id + '/runs')).json()).runs,
  ).toHaveLength(1);
  await finish(4);
});

test('the owner sees the shared reservation in the project overlay and can revoke a scheduled order', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const slug = 'qualitaet';
  const response = await page.request.post('/api/projects', {
    data: { name: 'Qualitätssicherung', slug, defaults: { executor: 'fake' } },
  });
  const { project, columns } = await response.json();
  const path = '/api/projects/' + project.id + '/automation';
  const { policy } = await (await page.request.get(path)).json();
  await page.request.put(path, {
    data: { ...policy, mode: 'pr', executor: 'fake', budget_usd: 2, pickup: false },
  });
  const card = async (title: string, body: string, extra: object = {}) =>
    (
      await (
        await page.request.post('/api/projects/' + slug + '/cards', {
          data: {
            title,
            kind: 'research',
            column_id: columns[0].id,
            body,
            agent_config: { executor: 'fake' },
            ...extra,
          },
        })
      ).json()
    ).card;
  const a = await card(
    'Messdaten aus dem Testlauf bereitstellen',
    'Die Messergebnisse für Desktop und mobile Geräte in einer Tabelle zusammenstellen.',
  );
  const t = await card(
    'Ladezeiten der Projektübersicht auswerten',
    'Prüfe, wie schnell die Projektübersicht auf Mobilgeräten lädt. Vergleiche die aktuellen Messwerte mit dem letzten Testlauf und nenne die drei größten Abweichungen.',
    { depends_on: [a.id] },
  );
  const scheduled = await card(
    'Barrierefreiheit des Ticketdialogs prüfen',
    'Prüfe Fokus und Tastaturbedienung.',
    { schedule: { at: new Date(Date.now() + 3600000).toISOString() } },
  );
  const finish = measure(page, info, 3);
  await page.goto('/projects/' + slug + '/' + t.ref);
  await page.getByRole('button', { name: 'Umsetzen lassen' }).click();
  await expect(pill(page)).toHaveText('Wartet auf ' + a.ref);
  await expect(page.getByText(/Gesamtauftrag · gemeldet/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('order-1440.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('order-390.png'), animations: 'disabled' });
  await page.goto('/projects/' + slug + '/' + scheduled.ref);
  await expect(page.getByText(/Der Auftrag übernimmt den einmaligen Termin/)).toBeVisible();
  await page.getByRole('button', { name: 'Umsetzen lassen' }).tap();
  await expect(pill(page)).toHaveText('Geplant');
  await page.reload();
  await page.getByRole('button', { name: 'Stoppen', exact: true }).tap();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stoppen' }).tap();
  await expect(pill(page)).toHaveText('Du bist dran');
  await expect(page.getByRole('region', { name: 'Auftragsautomatik' })).toContainText(
    'Von dir gestoppt.',
  );
  expect(
    (await (await page.request.get('/api/cards/' + scheduled.id + '/runs')).json()).runs,
  ).toEqual([]);
  await finish(4);
});

test('two providers require explicit permission in the project policy', async ({ page }) => {
  const slug = 'anbieterauswahl';
  const { policyUrl } = await project(page, slug);
  await page.goto('/projects/' + slug);
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).nth(1).click();
  const dialog = page.getByRole('dialog', { name: 'Projekt-Einstellungen' });
  await dialog.getByText('Auftragsautomatik', { exact: true }).click();
  await dialog.getByLabel('Automatik für dieses Projekt').selectOption('pr');
  await dialog.getByLabel('Agent für neue Aufträge').selectOption('claude-code');
  const allowed = dialog.getByRole('checkbox', { name: /beide Anbieter erlauben/ });
  await expect(allowed).not.toBeChecked();
  await allowed.check();
  await dialog.getByRole('button', { name: 'Auswirkungen prüfen' }).click();
  await dialog.getByRole('button', { name: 'Regel bestätigen und speichern' }).click();
  await expect(dialog.getByText('Auftragsautomatik gespeichert.')).toBeVisible();
  const { policy } = await (await page.request.get(policyUrl)).json();
  expect(policy).toMatchObject({ dual_cli: true, executor: 'claude-code' });
});

test('with the automation on, a code card in the ready column starts without a click', async ({
  page,
}) => {
  const slug = 'selbstlauf';
  await page.setViewportSize({ width: 1440, height: 960 });
  const { policyUrl } = await project(page, slug);
  await page.request.post('/api/projects/' + slug + '/repos', {
    data: { provider: 'local', name: 'demo', local_path: '/srv/fehlt' },
  });
  await page.goto('/projects/' + slug);
  await expect(page.getByText('Automatik an')).toHaveCount(0);
  const { policy } = await (await page.request.get(policyUrl)).json();
  const saved = await page.request.put(policyUrl, {
    data: { ...policy, mode: 'pr', executor: 'fake' },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.reload();
  const line = page.getByRole('status').filter({ hasText: 'Automatik an' });
  await expect(line).toContainText('alle offenen Karten sind bearbeitet');
  const shots = process.env.NEXT_STEP_SHOTS;
  if (shots) await page.screenshot({ path: shots + '/automatik-leer.png' });
  const { columns } = await (await page.request.get('/api/projects/' + slug + '/board')).json();
  const made = await page.request.post('/api/projects/' + slug + '/cards', {
    data: {
      title: 'Fehler beheben',
      body: 'x',
      kind: 'code',
      column_id: columns.find((c: { role: string }) => c.role === 'todo').id,
    },
  });
  const { card } = await made.json();
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/cards/' + card.id + '/runs')).json()).runs.length,
      { timeout: 15000 },
    )
    .toBe(1);
  await page.reload();
  await expect(line).toContainText('Fehler beheben');
  if (shots) await page.screenshot({ path: shots + '/automatik-karte.png' });
});
