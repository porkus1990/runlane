/** In every state of a card the main button does what a person expects next. */
import { expect, test, type Page, type Route } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const shots = process.env['NEXT_STEP_SHOTS'];
const url = 'https://github.com/octo/demo/pull/7';
const SHA = 'a'.repeat(40);

interface State {
  key: string;
  column: string;
  run?: { status: string; branch?: string | null; exit_reason?: string };
  pr?: { state: string; checks: string };
  followUps?: boolean;
  main: string | null;
  starts: boolean;
}

const states: State[] = [
  { key: 'neu', column: 'Bereit', main: 'Lauf starten', starts: true },
  {
    key: 'laeuft',
    column: 'Umsetzung',
    run: { status: 'running' },
    main: null,
    starts: false,
  },
  {
    key: 'abgebrochen',
    column: 'Bereit',
    run: { status: 'cancelled', exit_reason: 'cancelled' },
    main: 'Erneut starten',
    starts: true,
  },
  {
    key: 'fehlgeschlagen',
    column: 'Wartet auf dich',
    run: { status: 'failed', exit_reason: 'executor_error' },
    main: 'Erneut starten',
    starts: true,
  },
  { key: 'wartet', column: 'Wartet auf dich', main: 'Als erledigt markieren', starts: false },
  {
    key: 'review-pr',
    column: 'Review',
    run: { status: 'succeeded', branch: 'runlane/x' },
    pr: { state: 'open', checks: 'not_run' },
    main: 'Änderungen prüfen',
    starts: false,
  },
  {
    key: 'review-branch',
    column: 'Review',
    run: { status: 'succeeded', branch: 'runlane/x' },
    main: 'Änderungen prüfen',
    starts: false,
  },
  {
    key: 'review-bericht',
    column: 'Review',
    run: { status: 'succeeded', branch: null },
    main: 'Als erledigt markieren',
    starts: false,
  },
  {
    key: 'aufgeteilt',
    column: 'Wartet auf dich',
    run: { status: 'succeeded', branch: null },
    followUps: true,
    main: 'Weiter mit TEIL-1',
    starts: false,
  },
  {
    key: 'zu-frueh-erledigt',
    column: 'Erledigt',
    run: { status: 'succeeded', branch: null },
    followUps: true,
    main: 'Weiter mit TEIL-1',
    starts: false,
  },
  {
    key: 'erledigt',
    column: 'Erledigt',
    run: { status: 'succeeded', branch: 'runlane/x' },
    pr: { state: 'merged', checks: 'success' },
    main: null,
    starts: false,
  },
];

/** The server's answer; `null` when the page moved on meanwhile and nobody waits for it. */
async function answer(route: Route) {
  try {
    const response = await route.fetch();
    return { response, data: await response.json() };
  } catch {
    await route.abort().catch(() => undefined);
    return null;
  }
}

async function board(page: Page, slug: string) {
  const created = await page.request.post('/api/projects', { data: { name: slug, slug } });
  const { columns } = await created.json();
  return async (state: State) => {
    const column = columns.find((c: { name: string }) => c.name === state.column);
    const result = await page.request.post(`/api/projects/${slug}/cards`, {
      data: { title: 'Karte ' + state.key, body: 'Aufgabe', kind: 'action', column_id: column.id },
    });
    const { card } = await result.json();
    await page.route(`**/api/cards/${card.ref}`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const got = await answer(route);
      if (!got) return;
      const { response, data: detail } = got;
      if (state.followUps)
        detail.follow_ups = ['Auszahlung absichern', 'Rückbuchung erfassen'].map((title, i) => ({
          id: 'teil-' + i,
          ref: 'TEIL-' + (i + 1),
          title,
          column_id: columns[0].id,
          archived: false,
          done: false,
        }));
      if (state.pr) detail.card.pr = { number: 7, url, ...state.pr };
      await route.fulfill({ response, json: detail }).catch(() => undefined);
    });
    await page.route(`**/api/cards/${card.ref}/runs`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const got = await answer(route);
      if (!got) return;
      const { response, data } = got;
      const now = new Date().toISOString();
      if (state.run)
        data.runs = [
          {
            id: '01KSTEP000000000000000000' + states.indexOf(state),
            card_id: card.id,
            attempt: 1,
            executor: 'fake',
            created_at: now,
            started_at: now,
            finished_at: null,
            exit_reason: null,
            usage: null,
            result: {
              summary: 'Fertig.',
              revision: SHA,
              pr_url: state.pr ? url : null,
              tests: { command: 'test', passed: true, output: 'ok' },
            },
            ...state.run,
          },
        ];
      await route.fulfill({ response, json: data }).catch(() => undefined);
    });
    return card as { id: string; ref: string };
  };
}

for (const width of [1280, 390]) {
  test(`the main button follows the state of the card (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const slug = 'schritt' + width;
    const add = await board(page, slug);
    for (const state of states) {
      await test.step(state.key, async () => {
        const card = await add(state);
        await page.goto(`/projects/${slug}/${card.ref}`);
        const footer = page.locator('.tk-footer');
        // The runs of the card have arrived.
        await expect(page.getByRole('tab', { name: /Läufe/ })).toContainText(state.run ? '1' : '0');
        const main = footer.locator('.primary, .brand');
        if (state.main) {
          await expect(main).toHaveCount(1);
          await expect(main).toHaveText(new RegExp(state.main + '|In Warteschlange stellen'));
        } else await expect(main).toHaveCount(0);
        if (!state.starts)
          await expect(
            footer.getByRole('button', { name: /Lauf starten|Erneut starten/ }),
          ).toHaveCount(0);
        expect(await footer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
          0,
        );
        // Finished work opens with its result, the agent review is offered next to it.
        const result = page.getByRole('region', { name: 'Ergebnis', exact: true });
        await expect(result).toHaveCount(state.run?.status === 'succeeded' ? 1 : 0);
        if (state.followUps)
          await expect(result.getByRole('link', { name: /TEIL-/ })).toHaveCount(2);
        await expect(
          page.getByRole('button', { name: 'Karte wieder öffnen, bis alles fertig ist' }),
        ).toHaveCount(state.key === 'zu-frueh-erledigt' ? 1 : 0);
        // One sentence says what a start does.
        await expect(footer.getByText('Nach dem Start')).toHaveCount(
          state.starts || state.key === 'wartet' ? 1 : 0,
        );
        if (state.column === 'Review')
          await expect(
            result.getByRole('button', { name: 'Von Agent prüfen lassen' }),
          ).toBeInViewport();
        if (shots) await page.waitForTimeout(400);
        if (shots) await page.screenshot({ path: `${shots}/${width}-${state.key}.png` });
      });
    }
  });
}

test('review: checks that never ran do not block accepting, an agent can be asked', async ({
  page,
}) => {
  const add = await board(page, 'pruefung');
  const card = await add(states.find((s) => s.key === 'review-pr')!);
  await page.route(`**/api/cards/${card.id}/pull-request/review`, (route) =>
    route.fulfill({
      json: {
        url,
        sha: SHA,
        base: 'main',
        checks: 'not_run',
        files: [{ filename: 'app.ts', patch: '+button', additions: 1, deletions: 0 }],
      },
    }),
  );
  let asked = 0;
  await page.route(`**/api/cards/${card.id}/agent-review`, (route) => {
    asked++;
    return route.fulfill({ status: 201, json: { ref: 'PRUEFUNG-2' } });
  });
  await page.goto('/projects/pruefung/' + card.ref);
  await page.getByRole('button', { name: 'Von Agent prüfen lassen' }).click();
  await expect.poll(() => asked).toBe(1);
  await page.locator('.tk-footer').getByRole('button', { name: 'Änderungen prüfen' }).click();
  const main = page.getByRole('main');
  await expect(main.getByText('Die Tests des Agenten waren grün')).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/pruefseite.png`, fullPage: true });
  // Merging and closing the card alone are both behind the one confirmation.
  let accepted = 0;
  await page.route(`**/api/cards/${card.id}/pull-request/accept`, (route) => {
    accepted++;
    return route.fulfill({ status: 204 });
  });
  await page.route(`**/api/cards/${card.id}/pull-request/merge`, (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'git.merge_rejected', message: 'abgelehnt' } },
    }),
  );
  await main.getByRole('button', { name: 'Abnehmen und mergen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Abnehmen und mergen?' });
  await expect(dialog).toContainText('GitHub hat die Checks nicht gestartet');
  if (shots) await page.screenshot({ path: `${shots}/mergen.png` });
  await dialog.getByRole('button', { name: 'Jetzt mergen' }).click();
  await expect(dialog.getByRole('alert')).toContainText('GitHub lehnt den Merge ab');
  await dialog.getByRole('button', { name: 'Nur Karte abschließen, nicht mergen' }).click();
  await expect(main.getByRole('status')).toContainText('Der Pull Request bleibt offen.');
  expect(accepted).toBe(1);
});

test('a card that waits for a person is ticked off with one click', async ({ page }) => {
  const add = await board(page, 'haken');
  const card = await add(states.find((s) => s.key === 'wartet')!);
  await page.goto('/projects/haken/' + card.ref);
  await page.getByRole('button', { name: 'Als erledigt markieren' }).click();
  await expect(page.getByRole('button', { name: 'Als erledigt markieren' })).toHaveCount(0);
  const { columns, cards } = await (await page.request.get('/api/projects/haken/board')).json();
  const done = columns.find((c: { role: string }) => c.role === 'done');
  expect(cards.find((c: { ref: string }) => c.ref === card.ref).column_id).toBe(done.id);
});

test('an action says that it changes no code and can be switched before the start', async ({
  page,
}) => {
  await board(page, 'umstellen');
  await page.request.post('/api/projects/umstellen/repos', {
    data: { provider: 'local', owner: 'o', name: 'demo', local_path: '/srv/demo' },
  });
  const { columns } = await (await page.request.get('/api/projects/umstellen/board')).json();
  const created = await page.request.post('/api/projects/umstellen/cards', {
    data: { title: 'Fehler beheben', body: 'x', kind: 'action', column_id: columns[1].id },
  });
  const { card } = await created.json();
  await page.goto('/projects/umstellen/' + card.ref);
  const footer = page.locator('.tk-footer');
  await expect(footer.getByText('ändert der Agent keinen Code')).toBeVisible();
  if (shots) await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: `${shots}/umstellen.png` });
  await footer.getByRole('button', { name: /Auf „Code“ umstellen/ }).click();
  await expect(footer.getByText('ändert der Agent Code auf einem eigenen Branch')).toBeVisible();
  const after = await (await page.request.get('/api/cards/' + card.ref)).json();
  expect(after.card.kind).toBe('code');
});
