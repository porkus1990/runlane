/** What a run reports is visible on the card, and suggested criteria are taken over by a person. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

test('review findings, criteria, red checks, lost connection and suggestions', async ({ page }) => {
  const post = async (path: string, data: object) => {
    const response = await page.request.post('/api/projects' + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await post('', { name: 'Ergebnisse', slug: 'ergebnisse' });
  const { card } = await post('/ergebnisse/cards', {
    column_id: columns[0].id,
    title: 'Export prüfen',
    body: 'Text',
    kind: 'research',
  });
  const run = '00000000-0000-4000-8000-000000000001';
  const extra = [
    ['checks_failed', { run_id: run, source: 'ci' }],
    ['connection_lost', { run_id: run }],
    [
      'review_result',
      {
        findings: [
          {
            severity: 'blocker',
            file: 'src/export.ts',
            line: 12,
            title: 'Datei bleibt offen',
            detail: 'Der Stream `out` wird nie geschlossen.',
          },
        ],
      },
    ],
    [
      'criteria_result',
      { criteria: [{ index: 1, text: 'CSV lädt', status: 'not_met', evidence: 'Fehler 500' }] },
    ],
    ['criteria_suggested', { criteria: ['Export enthält die Kopfzeile'] }],
  ] as const;
  await page.route('**/api/cards/' + card.ref, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.events.push(
      ...extra.map(([type, payload], i) => ({
        ...body.events[0],
        id: 'x' + i,
        type,
        actor: 'system',
        payload,
      })),
    );
    await route.fulfill({ response, json: body });
  });
  let asked = 0;
  await page.route('**/api/cards/*/criteria/suggest', async (route) => {
    asked += 1;
    await route.fulfill({ status: 201, json: { card_id: run, run_id: run } });
  });

  await page.goto('/projects/ergebnisse/' + card.ref);
  const dialog = page.getByRole('dialog', { name: card.ref });
  await expect(dialog.getByText('CI rot: kein sauberes Ergebnis')).toBeVisible();
  await expect(dialog.getByText('Verbindung verloren, Lauf wartet')).toBeVisible();
  await expect(dialog.getByText('Datei bleibt offen')).toBeVisible();
  await expect(dialog.getByText('src/export.ts:12')).toBeVisible();
  await expect(dialog.locator('.tk-results code', { hasText: /^out$/ })).toBeVisible();
  await expect(dialog.getByText('Nicht erfüllt')).toBeVisible();
  await expect(dialog.getByText('Fehler 500')).toBeVisible();
  await dialog.getByRole('button', { name: 'Kriterien vorschlagen' }).click();
  await expect(dialog.getByRole('link', { name: 'Vorschlagslauf ansehen' })).toBeVisible();
  expect(asked).toBe(1);
  await dialog.getByRole('button', { name: 'Vorschlag übernehmen' }).click();
  await expect
    .poll(async () => {
      const detail = await (await page.request.get('/api/cards/' + card.ref)).json();
      return detail.card.acceptance;
    })
    .toBe('- [ ] Export enthält die Kopfzeile');
  await expect(dialog.getByRole('button', { name: 'Vorschlag übernehmen' })).toHaveCount(0);
  // Changing a setting below "more options" keeps the card open.
  await dialog.getByText('Weitere Optionen').click();
  await dialog.getByText('Agent-Einstellungen').click();
  await dialog.getByLabel('Freigabestufe').selectOption({ index: 1 });
  await expect
    .poll(async () => {
      const detail = await (await page.request.get('/api/cards/' + card.ref)).json();
      return Object.keys(detail.card.agent_config).length;
    })
    .toBeGreaterThan(0);
  await expect(dialog.getByLabel('Freigabestufe')).toBeVisible();
  // A refetch may still be on its way when the test ends.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
