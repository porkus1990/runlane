/** The changes of a run in the web app and comments on lines that start a follow-up run. */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });

const script = {
  steps: [
    { write: 'Grüße.txt', content: 'Hallo\n<img src=x onerror=alert(1)>\n' },
    { write: 'README.md', content: '# Test\nMehr dazu.\n' },
    { write: 'daten.bin', content: 'a\u0000b' },
    { remove: 'alt.txt' },
  ],
};

test('read the changes, comment two lines and send them into one follow-up run', async ({
  page,
}) => {
  const api = async (path: string, data?: object) => {
    const response = data
      ? await page.request.post(`/api${path}`, { data })
      : await page.request.get(`/api${path}`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const repo = createRepo('aenderungen');
  writeFileSync(`${repo}/alt.txt`, 'wird entfernt\n');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.org', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('add', '.');
  git('commit', '-m', 'alt');

  const { columns } = await api('/projects', { slug: 'aend', name: 'Änderungsprojekt' });
  await api('/projects/aend/repos', { provider: 'local', name: 'aend', local_path: repo });
  await api('/projects/aend/cards', {
    column_id: columns[1].id,
    title: 'Grüße ergänzen',
    body: `Ergänze Grüße.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });
  const { run } = await api('/cards/AEND-1/runs', {});
  await expect
    .poll(async () => (await api(`/runs/${run.id}`)).run.status, { timeout: 20_000 })
    .toBe('succeeded');

  await page.goto(`/runs/${run.id}`);
  await page.getByRole('button', { name: 'Änderungen' }).click();
  await expect(page.getByText('4 Dateien')).toBeVisible();
  await expect(page.getByText(/^git merge runlane\/aend-1/)).toBeVisible();
  const list = page.getByRole('list', { name: 'Dateiliste' });
  for (const name of ['Grüße.txt', 'README.md', 'daten.bin', 'alt.txt'])
    await expect(list.getByRole('button', { name })).toBeVisible();
  // Content stays text.
  await expect(page.locator('.rld').getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  await expect(page.locator('.rld img')).toHaveCount(0);
  await expect(page.getByText('Binärdatei, kein Inhalt angezeigt.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^alt\.txt.*gelöscht/ })).toBeVisible();

  await page.locator('.rld').getByText('Mehr dazu.').click();
  await page.getByLabel('Hinweis zu README.md, Zeile 2').fill('Bitte ausführlicher.');
  await page.getByRole('button', { name: 'Entfernte Zeile 1 kommentieren' }).click();
  await page.getByLabel('Hinweis zu alt.txt, Zeile 1').fill('Die Datei bleibt.');
  await page.keyboard.press('Control+Enter');
  // Unsent comments survive a reload.
  await page.reload();
  await expect(page.locator('.rld').getByText('Bitte ausführlicher.')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Nachbessern (2 Hinweise)' }).click();
  await expect(page).not.toHaveURL(new RegExp(run.id));
  await expect(page.getByRole('heading', { name: /Lauf 2/ })).toBeVisible();

  await expect(page.getByRole('status').filter({ hasText: 'Erfolgreich' })).toBeVisible();
  const { runs } = await api('/cards/AEND-1/runs');
  expect(runs).toHaveLength(2);
  const { run: followUp } = await api(`/runs/${runs[1].id}`);
  expect(followUp.prompt).toContain('Datei: README.md\nInhalt: Mehr dazu.');
  expect(followUp.prompt).toContain('Datei: alt.txt\nInhalt: wird entfernt');

  // The card offers the same view.
  await page.goto('/projects/aend/AEND-1');
  const panel = page.locator('dialog.tk-drawer');
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  await panel.getByRole('button', { name: 'Änderungen' }).click();
  await expect(panel.getByRole('list', { name: 'Dateiliste' })).toBeVisible();

  // A run from a runner that does not upload changes says so.
  await page.route('**/api/runs/*/diff', (route) =>
    route.fulfill({ json: { diff: null, branch: null, merge_command: null } }),
  );
  await page.goto(`/runs/${run.id}`);
  await page.getByRole('button', { name: 'Änderungen' }).click();
  await expect(page.getByText('Für diesen Lauf liegen keine Änderungen vor.')).toBeVisible();
});
