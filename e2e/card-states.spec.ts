/**
 * The one state of a card: on the tile, in the card and on the main button, which is pressed for
 * real. States come from the server with the scripted agent; the two that need a pull request on
 * GitHub are put into its answers.
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { workState, type CardState } from '../packages/shared/src/work-state.ts';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });
test.setTimeout(120_000);

const shots = process.env['STATE_SHOTS'];
const fence = '```';

async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

async function api(page: Page, method: 'get' | 'post' | 'put', url: string, data?: object) {
  const response = await page.request[method]('/api' + url, data ? { data } : undefined);
  expect(response.ok(), await response.text()).toBe(true);
  return response.status() === 204 ? null : response.json();
}

/** The parts of the server's answers that the specs rewrite. */
interface Answer {
  card: { pr: unknown };
  state: unknown;
  cards: { id: string; pr: unknown }[];
  rows: [string, ...unknown[]][];
}

interface Card {
  id: string;
  ref: string;
  column_id: string;
}

/** A project with the standing order of the automation, and cards with a scripted agent. */
async function project(page: Page, slug: string, { pickup = false } = {}) {
  const { project, columns } = await api(page, 'post', '/projects', {
    name: slug,
    slug,
    defaults: { executor: 'fake' },
  });
  const path = `/projects/${project.id}/automation`;
  const { policy } = await api(page, 'get', path);
  await api(page, 'put', path, {
    ...policy,
    mode: 'pr',
    executor: 'fake',
    budget_usd: 5,
    pickup,
  });
  const column = (role: string) => columns.find((c: { role: string }) => c.role === role).id;
  const card = async (
    title: string,
    script: object = {},
    extra: Record<string, unknown> = {},
  ): Promise<Card> =>
    (
      await api(page, 'post', `/projects/${slug}/cards`, {
        title,
        kind: 'research',
        column_id: column('todo'),
        body: `Aufgabe\n\n${fence}runlane-fake\n${JSON.stringify(script)}\n${fence}`,
        agent_config: { executor: 'fake' },
        ...extra,
      })
    ).card;
  const start = async (target: Card) => {
    const order = await api(page, 'get', `/cards/${target.id}/automation`);
    const current = await api(page, 'get', `/cards/${target.ref}`);
    await api(page, 'post', `/cards/${target.id}/automation`, {
      action: 'start',
      version: order.intent?.version ?? 0,
      policy_version: order.policy.version,
      operation_id: `start-${target.id}`,
      updated_at: current.card.updated_at,
    });
  };
  return { slug, columns, column, card, start };
}

const stateOf = async (page: Page, card: Card): Promise<CardState | null> =>
  (await api(page, 'get', `/cards/${card.id}/automation`)).state;

async function reaches(page: Page, card: Card, id: string, code?: string) {
  await expect
    .poll(async () => (await stateOf(page, card))?.id + ':' + (await stateOf(page, card))?.code, {
      timeout: 45_000,
    })
    .toMatch(new RegExp(`^${id}:${code ?? '.*'}$`));
}

const tile = (page: Page, card: Card) =>
  page.locator('li').filter({ has: page.getByText(card.ref, { exact: true }) });
const footer = (page: Page) => page.locator('dialog.tk-drawer .tk-footer');
const main = (page: Page) => footer(page).locator('.brand, .btn.primary');

/** The tile and the card show the same words; the card has exactly the expected main button. */
async function shows(
  page: Page,
  slug: string,
  card: Card,
  name: string,
  expected: { label: RegExp; main: string | null; tileMain?: boolean; buttons: string[] },
) {
  await page.goto(`/projects/${slug}`);
  const onBoard = tile(page, card);
  await onBoard.scrollIntoViewIfNeeded();
  await expect(onBoard.locator('.state-pill')).toHaveText(expected.label);
  if (expected.tileMain)
    await expect(onBoard.locator('[data-action]')).toHaveText([expected.main!]);
  else await expect(onBoard.locator('[data-action]')).toHaveCount(0);
  expect(await onBoard.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, `${name}-board`);
  await page.goto(`/projects/${slug}/${card.ref}`);
  const drawer = page.locator('dialog.tk-drawer');
  await expect(drawer.locator('.tk-bar .state-pill')).toHaveText(expected.label);
  await expect(
    drawer.getByRole('region', { name: 'Auftragsautomatik' }).locator('.state-pill'),
  ).toHaveText(expected.label);
  await expect(footer(page).locator('[data-action]')).toHaveText(expected.buttons);
  await expect(main(page)).toHaveCount(expected.main ? 1 : 0);
  if (expected.main) await expect(main(page)).toHaveText(expected.main);
  // Nothing of the old buttons is left next to them.
  await expect(
    footer(page).getByRole('button', { name: /Pausieren|widerrufen|Lauf starten|Erneut starten/ }),
  ).toHaveCount(0);
  expect(await drawer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, `${name}-card`);
}

const press = (page: Page, name: string) =>
  footer(page).getByRole('button', { name, exact: true }).click();

const stop = async (page: Page, card: Card) => {
  await press(page, 'Stoppen');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stoppen' }).click();
  await reaches(page, card, 'you', 'stopped');
  await expect(footer(page).locator('[data-action]')).toHaveText([
    'Agent weitermachen lassen',
    'Erledigt',
  ]);
};

const long = { steps: [{ sleep_ms: 600_000 }] };
const done = { outcome: { result: { summary: 'Ergebnis', completed: true } } };
const open = {
  outcome: {
    result: {
      summary: 'Teilweise fertig',
      completed: false,
      missing:
        'Der Zugang zur Verwaltungskonsole fehlt. Ohne ihn lässt sich die Einstellung weder prüfen noch ändern. ' +
        'Bitte den Zugang einrichten und danach die Weiterleitung einmal von Hand aufrufen.',
    },
  },
};

const cancelRuns = async (page: Page, card: Card) => {
  const { runs } = await api(page, 'get', `/cards/${card.id}/runs`);
  for (const run of runs)
    if (['queued', 'claimed', 'preparing', 'running', 'needs_input'].includes(run.status))
      await page.request.post(`/api/runs/${run.id}/cancel`);
};

for (const width of [1440, 390]) {
  const at = (name: string) => `${width}-${name}`;

  test(`working and waiting states (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const p = await project(page, 'z-lauf' + width);
    const running = await p.card('Läuft gerade', long);
    const waiting = await p.card('Kommt danach', long);
    const dependent = await p.card('Hängt an der ersten', {}, { depends_on: [running.id] });
    await p.start(running);
    await reaches(page, running, 'run');
    await p.start(waiting);
    await reaches(page, waiting, 'wait');
    await p.start(dependent);
    await reaches(page, dependent, 'hold', 'dependency');

    await shows(page, p.slug, running, at('run'), {
      label: /^Läuft$/,
      main: 'Lauf ansehen',
      buttons: ['Abbrechen', 'Lauf ansehen'],
    });
    await press(page, 'Lauf ansehen');
    await expect(page).toHaveURL(/\/runs\//);

    await page.goto('/agents');
    await expect(page.getByText('Läuft gerade').first()).toBeVisible();
    await shot(page, at('agents'));

    await shows(page, p.slug, dependent, at('hold'), {
      label: new RegExp(`^Wartet auf ${running.ref}$`),
      main: null,
      buttons: ['Stoppen'],
    });
    await stop(page, dependent);

    await shows(page, p.slug, waiting, at('wait'), {
      label: /^Wartet auf freien Platz$/,
      main: null,
      buttons: ['Stoppen'],
    });
    await stop(page, waiting);
    await cancelRuns(page, running);
  });

  test(`waiting for the limit (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    // Only the standing order waits for a limit by itself; it also takes the card on its own.
    const p = await project(page, 'z-limit' + width, { pickup: true });
    // A model of its own: the lock of a usage limit must not hold up other specs.
    const card = await p.card(
      'Wartet aufs Limit',
      { outcome: { status: 'failed', exit_reason: 'usage_limit', result: null } },
      { agent_config: { executor: 'fake', model: 'limit' + width } },
    );
    await reaches(page, card, 'limit');
    await shows(page, p.slug, card, at('limit'), {
      label: /^Wartet aufs Limit \(bis .*\d\d:\d\d\)$/,
      main: null,
      buttons: ['Stoppen'],
    });
    await stop(page, card);
  });

  test(`a question waits for an answer (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const p = await project(page, 'z-frage' + width);
    const card = await p.card('Frage', {
      steps: [{ ask: 'Soll die Weiterleitung auch für alte Adressen gelten?' }],
      ...done,
    });
    await p.start(card);
    await reaches(page, card, 'ask', 'question');
    const expected = {
      label: /^Frage an dich$/,
      main: 'Antworten',
      tileMain: true,
      buttons: ['Agent entscheiden lassen', 'Antworten'],
    };
    await shows(page, p.slug, card, at('question'), expected);
    await expect(page.getByRole('button', { name: 'Antwort schreiben' })).toHaveCount(0);
    await press(page, 'Antworten');
    await expect(page.getByLabel('Rückfrage beantworten')).toBeFocused();

    // From the tile the card opens with the cursor in the answer field.
    await page.goto('/projects/' + p.slug);
    await tile(page, card).getByRole('button', { name: 'Antworten' }).click();
    await expect(page.getByLabel('Rückfrage beantworten')).toBeFocused();
    await page.getByLabel('Rückfrage beantworten').fill('Ja, auch für alte.');
    await page.getByRole('button', { name: 'Senden', exact: true }).click();
    // The state changes without a reload.
    await expect(page.locator('dialog.tk-drawer .tk-bar .state-pill')).toHaveText('Erledigt', {
      timeout: 45_000,
    });
  });

  test(`an approval is decided (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const p = await project(page, 'z-frei' + width);
    const card = await p.card('Freigabe', {
      steps: [
        {
          approval: {
            plugin_id: 'gmail',
            tool: 'gmail.send',
            preview: 'email',
            input: { to: 'max@example.org', subject: 'Donnerstag', body: 'Bis dann.' },
          },
        },
      ],
    });
    await p.start(card);
    await reaches(page, card, 'ask', 'approval');
    await shows(page, p.slug, card, at('approval'), {
      label: /^Freigabe nötig$/,
      main: 'Entscheiden',
      tileMain: true,
      buttons: ['Entscheiden'],
    });
    await press(page, 'Entscheiden');
    await expect(page.locator('#card-approvals')).toBeFocused();
    await page.goto('/projects/' + p.slug);
    await tile(page, card).getByRole('button', { name: 'Entscheiden' }).click();
    await expect(page).toHaveURL(/\/approvals\//);
    await page.getByRole('button', { name: 'Ablehnen' }).click();
  });

  test(`what is missing is named; continue and done (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const p = await project(page, 'z-dran' + width);
    const card = await p.card('Zugang fehlt', open);
    const second = await p.card('Noch etwas offen', open);
    await p.start(card);
    await reaches(page, card, 'you', 'open_points');
    await p.start(second);
    await reaches(page, second, 'you', 'open_points');
    const expected = {
      label: /^Du bist dran$/,
      main: 'Erledigt',
      tileMain: true,
      buttons: ['Agent weitermachen lassen', 'Erledigt'],
    };
    await shows(page, p.slug, card, at('you'), expected);
    const panel = page.getByRole('region', { name: 'Auftragsautomatik' });
    await expect(panel).toContainText('Noch offen: Der Zugang zur Verwaltungskonsole fehlt.');
    await panel.getByRole('button', { name: 'mehr' }).click();
    await expect(panel.getByRole('button', { name: 'weniger' })).toBeVisible();

    await page.goto('/inbox');
    await expect(page.getByRole('link', { name: /Zugang fehlt/ })).toContainText('Du bist dran');
    await shot(page, at('inbox'));
    await page.goto('/');
    await shot(page, at('home'));

    await page.goto(`/projects/${p.slug}/${second.ref}`);
    await press(page, 'Agent weitermachen lassen');
    const dialog = page.getByRole('dialog', { name: /Agent weitermachen lassen/ });
    await dialog.getByRole('textbox').fill('Der Zugang ist jetzt da.');
    await shot(page, at('continue'));
    await dialog.getByRole('button', { name: 'Weitermachen lassen' }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(async () => (await api(page, 'get', `/cards/${second.id}/runs`)).runs.length)
      .toBeGreaterThan(1);

    await page.goto(`/projects/${p.slug}/${card.ref}`);
    await press(page, 'Erledigt');
    await reaches(page, card, 'done');
    await shows(page, p.slug, card, at('done'), { label: /^Erledigt$/, main: null, buttons: [] });
    // Without a button there is no bar either; on the desktop it still holds "close".
    await expect(footer(page)).toBeVisible({ visible: width > 530 });
    expect((await api(page, 'get', `/cards/${card.ref}`)).card.column_id).toBe(p.column('done'));
  });

  test(`"Done" while an agent works asks first; "no" puts the card back (${width})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const p = await project(page, 'z-rueck' + width);
    const card = await p.card('Läuft noch', long);
    await p.start(card);
    await reaches(page, card, 'run');
    const before = (await api(page, 'get', `/cards/${card.ref}`)).card.column_id;
    await page.goto('/projects/' + p.slug);
    await tile(page, card)
      .getByRole('button', { name: /· Schnellaktionen$/ })
      .click();
    const quick = page.getByRole('dialog', { name: 'Läuft noch' });
    await quick.getByRole('combobox').selectOption(p.column('done'));
    const question = page.getByRole('alertdialog');
    await expect(question).toContainText('Ein Agent arbeitet noch.');
    await shot(page, at('confirm'));
    await question.getByRole('button', { name: 'Abbrechen' }).click();
    await expect
      .poll(async () => (await api(page, 'get', `/cards/${card.ref}`)).card.column_id)
      .toBe(before);
    await page.goto('/projects/' + p.slug);
    await tile(page, card)
      .getByRole('button', { name: /· Schnellaktionen$/ })
      .click();
    await quick.getByRole('combobox').selectOption(p.column('done'));
    await question.getByRole('button', { name: 'Trotzdem erledigen' }).click();
    await reaches(page, card, 'done');
  });

  for (const which of ['check', 'merge'] as const) {
    test(`${which}: a pull request on GitHub (${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const p = await project(page, `z-${which}${width}`);
      const card = await p.card('Farben anpassen', open);
      await p.start(card);
      await reaches(page, card, 'you');
      const url = 'https://github.com/octo/demo/pull/42';
      let merged = 0;
      const state = () =>
        workState({
          order: { state: 'review', reason: which === 'check' ? 'checks_pending' : 'merge_yours' },
          run: null,
          cancelledBy: null,
          queueReason: null,
          pr: { state: 'open', mergeable: true },
          role: 'review',
          approval: null,
          pluginPending: false,
          rights: { owner: true, develop: true, review: true, answer: true },
        })!;
      const pr = { number: 42, url, state: 'open', checks: 'success' };
      const rewrite = (pattern: string, change: (data: Answer) => void) =>
        page.route(pattern, async (route: Route) => {
          if (route.request().method() !== 'GET') return route.continue();
          try {
            const response = await route.fetch();
            const data = await response.json();
            change(data);
            await route.fulfill({ response, json: data });
          } catch {
            await route.abort().catch(() => undefined);
          }
        });
      await rewrite(`**/api/cards/${card.ref}`, (d) => (d.card.pr = pr));
      await rewrite(`**/api/cards/${card.id}/automation`, (d) => (d.state = state()));
      await rewrite(`**/api/projects/${p.slug}/board*`, (d) => {
        for (const c of d.cards) if (c.id === card.id) c.pr = pr;
      });
      await rewrite('**/api/workspace?view=compact*', (d) => {
        for (const row of d.rows)
          if (row[0] === card.id) (row[6] as { state: unknown }).state = state();
      });
      await page.route(`**/api/cards/${card.id}/pull-request/merge`, async (route) => {
        if (route.request().method() === 'GET')
          return route.fulfill({
            json: {
              url,
              base: 'main',
              sha: 'abcd1234',
              checks: 'success',
              title: 'Farben anpassen',
              head: 'runlane/farben',
            },
          });
        merged++;
        await route.fulfill({ status: 204 });
      });
      await shows(
        page,
        p.slug,
        card,
        at(which),
        which === 'check'
          ? { label: /^Wird geprüft$/, main: null, buttons: ['PR ansehen', 'Mergen'] }
          : {
              label: /^Bereit zum Mergen$/,
              main: 'Mergen',
              tileMain: true,
              buttons: ['Änderungen ansehen', 'Agent weitermachen lassen', 'Erledigt', 'Mergen'],
            },
      );
      await press(page, 'Mergen');
      const dialog = page.getByRole('dialog', { name: 'PR #42 auf GitHub mergen?' });
      await expect(dialog.getByRole('button', { name: 'Jetzt mergen' })).toBeVisible();
      await shot(page, at(which + '-dialog'));
      await dialog.getByRole('button', { name: 'Jetzt mergen' }).click();
      await expect.poll(() => merged).toBe(1);
    });
  }
}
