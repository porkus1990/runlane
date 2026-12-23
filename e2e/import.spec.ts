/** AP 4.2: import a local folder with the fake agent and take it over. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

/** The projects root of the embedded runner, see playwright.config.ts. */
const root = resolve(`${process.env['E2E_DATA'] ?? 'data/e2e'}-projects`);

test.beforeAll(() => {
  const folder = join(root, 'importdemo');
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'Demo\n');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.org', ...args], {
      cwd: folder,
    });
  git('init', '--quiet', '--initial-branch=main');
  git('add', '.');
  git('commit', '--quiet', '-m', 'start');
});

/** The fake agent takes its script from the notes for the agent. */
const proposal = {
  summary: 'Ein Demo-Projekt.',
  cards: [
    { title: 'Anleitung schreiben', source: 'README.md' },
    { title: 'Nicht gewollt', source: 'TODO in x.ts' },
  ],
};
const script = JSON.stringify({
  outcome: { result: { summary: JSON.stringify(proposal) } },
});
const hint = '```werkbank-fake\n' + script + '\n```';

test('scan a folder, analyse, choose and take over', async ({ page }) => {
  await page.goto('/import');
  await page.getByRole('button', { name: 'Lokale Ordner' }).click();
  await page.getByRole('button', { name: 'Ordner durchsuchen' }).click();
  await page.getByRole('checkbox', { name: /importdemo/ }).check();
  await page.getByRole('button', { name: 'Weiter mit 1 Repository' }).click();

  await page.getByLabel('Hinweise für den Agent (optional)').fill(hint);
  // The choice only shows with several agents; without any CLI installed (CI) there is just `fake`.
  const agent = page.getByLabel('Agent', { exact: true });
  if ((await agent.count()) > 0) await agent.selectOption('fake');
  await page.getByRole('button', { name: 'Analyse starten' }).click();

  await expect(page.getByRole('checkbox', { name: /Anleitung schreiben/ })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole('checkbox', { name: /Nicht gewollt/ }).uncheck();
  const kind = page.getByLabel('Typ von „Anleitung schreiben“');
  await expect(kind).toHaveValue('code');
  await kind.selectOption('research');
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await page.getByRole('link', { name: 'Board „importdemo“ öffnen' }).click();

  await expect(page).toHaveURL(/\/projects\/importdemo$/);
  await expect(page.getByText('Anleitung schreiben')).toBeVisible();
  await expect(page.getByText('Nicht gewollt')).toHaveCount(0);
});
