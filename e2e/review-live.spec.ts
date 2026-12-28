import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

const initialSha = 'a'.repeat(40);
const updatedSha = 'b'.repeat(40);
const base = 'main';
const criterion = 'Die Speicheranzeige stimmt mit dem Server überein.';
const openPoint = 'Überprüfe die Ausgabe bei vollem Datenträger';

async function openReview(page: Page, slug: string) {
  const name = 'Speicheranzeige prüfen';
  const project = await page.request.post('/api/projects', { data: { name, slug } });
  expect(project.ok(), await project.text()).toBe(true);
  const { columns } = await project.json();
  const review = columns.find((column: { role: string }) => column.role === 'review');
  expect(review).toBeDefined();
  const created = await page.request.post(`/api/projects/${slug}/cards`, {
    data: {
      title: 'Freien Speicher anzeigen',
      body: 'Ergänze die Anzeige des freien Speichers.',
      column_id: review.id,
      acceptance: criterion,
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { card } = await created.json();
  const url = `https://github.com/test-org/${slug}/pull/42`;
  const state = { sha: initialSha, recordedSha: initialSha };
  const posted: unknown[] = [];
  // Fetch once so the post-decision refetch cannot outlive the browser context.
  const response = await page.request.get(`/api/cards/${card.ref}`);
  expect(response.ok(), await response.text()).toBe(true);
  const detail = await response.json();
  detail.card.pr = { number: 42, url, state: 'open', checks: 'success' };
  await page.route(`**/api/cards/${card.ref}`, (route) => route.fulfill({ json: detail }));
  await page.route(`**/api/cards/${card.ref}/runs`, (route) =>
    route.fulfill({
      json: {
        runs: [
          {
            id: 'existing-run',
            status: 'succeeded',
            executor: 'claude-code',
            result: {
              revision: state.recordedSha,
              pr_url: url,
              summary: 'Die Anzeige verwendet den gemessenen Speicherplatz.',
              open_points: [openPoint],
            },
          },
        ],
        waiting_for: [],
      },
    }),
  );
  const path = `/api/cards/${card.id}/pull-request/`;
  await page.route(`**${path}review`, (route) => {
    if (route.request().method() === 'POST') {
      posted.push(route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({
      json: {
        url,
        sha: state.sha,
        base,
        checks: 'success',
        browserCheck:
          state.sha === initialSha
            ? {
                status: 'passed',
                profile: 'checkout',
                device: 'mobile',
                testedAt: '2026-03-20T09:00:00Z',
                screenshot:
                  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
              }
            : { status: 'unavailable' },
        files: [
          {
            filename: 'src/disk.ts',
            additions: 1,
            deletions: 1,
            patch: '- const free = 0;\n+ const free = disk.free;',
          },
        ],
      },
    });
  });
  await page.goto(`/tasks/${slug}/${card.ref}?review=true`);
  await expect(page.getByRole('heading', { name: 'Prüfbericht' })).toBeVisible();
  return { path, posted, state, url };
}

for (const width of [1440, 390]) {
  test(`signed-in review uses real action routes on ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const { path, posted, url } = await openReview(page, `live-review-${width}`);
    const approvals: unknown[] = [];
    await page.route(`**${path}merge`, (route) => {
      expect(route.request().method()).toBe('POST');
      approvals.push(route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    });
    const main = page.getByRole('main');
    const proof = main.getByText(/Lokaler Browsertest bestanden/);
    await proof.click();
    await expect(main.getByRole('img', { name: 'Aufnahme vor der Anmeldung' })).toBeVisible();
    await proof.click();
    await main.getByRole('button', { name: 'Diff', exact: true }).click();
    const diff = main.locator('.diff');
    await expect(diff.getByText('src/disk.ts', { exact: true })).toBeVisible();
    await expect(diff.getByText('− const free = 0;', { exact: true })).toBeVisible();
    await expect(diff.getByText('+ const free = disk.free;', { exact: true })).toBeVisible();
    const file = { name: 'review.png', mimeType: 'image/png', buffer: await diff.screenshot() };
    const tools = main.getByRole('button', { name: 'Werkzeuge für PR #42' });
    await tools.click();
    const toolDialog = page.getByRole('dialog', { name: 'Werkzeuge für PR #42' });
    await expect(
      toolDialog.getByRole('link', { name: 'Pull Request auf GitHub öffnen' }),
    ).toHaveAttribute('href', url);
    await toolDialog.getByText('Screenshots vergleichen', { exact: true }).click();
    await toolDialog.getByLabel('Vorher', { exact: true }).setInputFiles(file);
    await toolDialog.getByLabel('Nachher', { exact: true }).setInputFiles(file);
    await expect(toolDialog.getByRole('img')).toHaveCount(2);
    await toolDialog.locator('summary').filter({ hasText: 'Kommentar zum Pull Request' }).click();
    const message = 'Der Vergleich ist nachvollziehbar.';
    await toolDialog.getByRole('textbox', { name: 'Kommentar zum Pull Request' }).fill(message);
    await toolDialog.getByRole('button', { name: 'Auf GitHub kommentieren' }).click();
    await expect(toolDialog.getByRole('status')).toHaveText('Kommentar veröffentlicht.');
    expect(posted).toEqual([{ url, sha: initialSha, body: message }]);
    await page.keyboard.press('Escape');
    await expect(toolDialog).toBeHidden();
    await expect(tools).toBeFocused();
    await main.getByRole('button', { name: 'Abnehmen und mergen', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Abnehmen und mergen?' });
    await expect(dialog).toContainText(`Offene Punkte: ${openPoint}.`);
    await expect(dialog).toContainText(
      `PR #42 wird in ${base} gemergt und die Karte abgeschlossen.`,
    );
    await dialog.getByRole('button', { name: 'Jetzt mergen' }).click();
    await expect(dialog).toBeHidden();
    await expect(main.getByRole('status')).toContainText('Der Pull Request ist gemergt.');
    expect(approvals).toEqual([
      { url, sha: initialSha, base, checks: 'success', method: 'squash', acceptance: criterion },
    ]);
  });
}

test('live rework reloads a changed revision before continuing its matching run', async ({
  page,
}) => {
  const { state } = await openReview(page, 'live-rework');
  const followUps: unknown[] = [];
  await page.route('**/api/runs/existing-run/rework', (route) => {
    expect(route.request().method()).toBe('POST');
    followUps.push(route.request().postDataJSON());
    return route.fulfill({ json: { run: { id: 'follow-up', status: 'queued' } } });
  });
  const revise = page
    .getByRole('main')
    .getByRole('button', { name: 'Nachbesserung anfordern', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Nachbesserung anfordern' });
  const feedback = dialog.getByRole('textbox', { name: 'Auftrag an Claude Code' });
  const submit = dialog.getByRole('button', { name: 'Nachbesserung anfordern', exact: true });
  await revise.click();
  await expect(feedback).toHaveValue(openPoint);
  await feedback.fill('Diese Bitte bezieht sich auf den vorherigen Commit.');
  state.sha = updatedSha;
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('Der Pull Request hat sich geändert.');
  expect(followUps).toHaveLength(0);
  state.recordedSha = updatedSha;
  await dialog.getByRole('button', { name: 'Änderungen neu laden' }).click();
  await expect(page.getByRole('main').getByText(/bbbbbbb/)).toBeVisible();
  await revise.click();
  await expect(feedback).toHaveValue(openPoint);
  const request = 'Ergänze einen automatisierten Test für einen vollen Datenträger.';
  await feedback.fill(request);
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('main').getByRole('status')).toContainText(request);
  expect(followUps).toEqual([{ feedback: request }]);
});

test('a pull request with stored changes takes comments on lines', async ({ page }) => {
  const followUps: unknown[] = [];
  await page.route('**/api/runs/existing-run/diff', (route) =>
    route.fulfill({
      json: {
        branch: 'runlane/demo-1',
        merge_command: null,
        diff: {
          more: 0,
          files: [
            {
              path: 'src/disk.ts',
              status: 'modified',
              additions: 1,
              deletions: 0,
              hunks: [
                {
                  header: '',
                  lines: [{ kind: '+', old: null, new: 7, text: 'const free = disk.free;' }],
                },
              ],
            },
          ],
        },
      },
    }),
  );
  await page.route('**/api/runs/existing-run/rework', (route) => {
    followUps.push(route.request().postDataJSON());
    return route.fulfill({ json: { run: { id: 'follow-up', status: 'queued' } } });
  });
  const { state } = await openReview(page, 'live-lines');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Diff', exact: true }).click();
  await main.getByRole('button', { name: 'Zeile 7 kommentieren' }).click();
  await main.getByLabel('Hinweis zu src/disk.ts, Zeile 7').fill('Einheit fehlt.');
  const send = main.getByRole('button', { name: 'Nachbessern (1 Hinweis)' });
  // A pull request that moved meanwhile takes no comments on the old lines.
  state.sha = updatedSha;
  await send.click();
  await expect(main.getByRole('alert')).toBeVisible();
  expect(followUps).toHaveLength(0);
  state.sha = initialSha;
  await send.click();
  await expect(main.getByRole('status').filter({ hasText: 'Nachbesserung' })).toBeVisible();
  expect(followUps).toEqual([
    { comments: [{ file: 'src/disk.ts', side: 'new', line: 7, text: 'Einheit fehlt.' }] },
  ]);
});
