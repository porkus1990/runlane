/** AP 2.6: a card dragged to "Umsetzung" runs with the fake executor; question, answer, actions. */
import { expect, test, type Page } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });
test.describe.configure({ mode: 'serial' });

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

const script = {
  steps: [
    { message: 'Ich sehe mir das Projekt an.' },
    {
      event: {
        type: 'tool_call',
        payload: { call_id: 'c1', tool: 'Bash', input: { command: 'ls -la' } },
      },
    },
    {
      event: {
        type: 'tool_result',
        payload: { call_id: 'c1', output: 'README.md', is_error: false },
      },
    },
    {
      event: {
        type: 'log',
        payload: {
          level: 'info',
          message: 'Im Terminal sichtbar: Workspace LAUF-1. Öffnen: herdr workspace focus wJ',
        },
      },
    },
    { ask: 'Soll die Begrüßung auf Deutsch sein?' },
    { write: 'gruss.txt', content: 'Hallo\n' },
    {
      event: {
        type: 'usage',
        payload: { cost_usd: 0.0421, input_tokens: 12400, output_tokens: 860 },
      },
    },
    { message: 'Die Datei ist angelegt.' },
  ],
  outcome: {
    result: {
      summary: 'Begrüßung als **gruss.txt** angelegt.',
      files_changed: ['gruss.txt'],
      open_points: ['Übersetzung ins Englische'],
    },
  },
};

test('drag a card to Umsetzung, watch the run and answer its question', async ({ page }) => {
  const api = async (path: string, data: object) => {
    const response = await page.request.post(`/api${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await api('/projects', {
    slug: 'lauf',
    name: 'Laufprojekt',
    defaults: { test_command: 'grep -qx Hallo gruss.txt' },
  });
  await api('/projects/lauf/repos', {
    provider: 'local',
    name: 'lauf',
    local_path: createRepo('lauf'),
  });
  await api('/projects/lauf/cards', {
    column_id: columns[1].id,
    title: 'Begrüßung einbauen',
    body: `Lege eine Begrüßung an.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });

  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/projects/lauf');
  const card = page.getByRole('button', { name: /Begrüßung einbauen/ });
  const from = (await card.boundingBox())!;
  const to = (await column(page, 'Umsetzung').boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 80, { steps: 15 });
  await page.mouse.up();

  // The run asks: the card waits for the owner and says so.
  const waiting = column(page, 'Wartet auf dich').getByRole('button', { name: /Begrüßung/ });
  await expect(waiting).toContainText('Wartet auf Antwort');

  await waiting.click();
  await page.getByRole('tab', { name: /Läufe/ }).click();
  const runs = page.getByRole('dialog', { name: 'LAUF-1' }).getByRole('region', { name: 'Läufe' });
  await runs.getByRole('link', { name: /Lauf 1/ }).click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByRole('heading', { name: /Lauf 1: Begrüßung/ })).toBeVisible();
  await expect(page.getByText('herdr workspace focus wJ', { exact: true })).toBeVisible();
  await page.getByText('Bash', { exact: true }).click();
  await expect(page.getByText('README.md', { exact: true })).toBeVisible();

  await page.getByLabel('Antwort an den Agent').fill('Ja, auf Deutsch.');
  await page.getByRole('button', { name: 'Antworten' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Erfolgreich' })).toBeVisible();
  await expect(page.getByText('Antwort: Ja, auf Deutsch.')).toBeVisible();
  await expect(page.getByText('0,0421 $')).toBeVisible();
  await expect(page.getByText('Tests erfolgreich')).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: /^gruss\.txt$/ })).toBeVisible();

  await page.getByRole('link', { name: 'Zurück zu LAUF-1' }).click();
  await expect(page.getByRole('main').getByLabel('Spalte')).toHaveValue(
    await page
      .getByRole('main')
      .getByLabel('Spalte')
      .locator('option', { hasText: 'Review' })
      .evaluate((o: HTMLOptionElement) => o.value),
  );
});

test('rework, answer through the comments and cancel', async ({ page }) => {
  await page.goto('/projects/lauf/LAUF-1');
  const panel = page.locator('dialog.tk-drawer');
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  const runs = panel.getByRole('region', { name: 'Läufe' });
  await runs.getByRole('button', { name: 'Nachbessern' }).click();
  await runs.getByLabel('Was soll geändert werden?').fill('Bitte höflicher.');
  await runs.getByRole('button', { name: 'Nachbessern starten' }).click();

  await expect(runs.getByRole('link', { name: /Lauf 2.*Wartet auf Antwort/ })).toBeVisible();
  const question = panel.getByRole('region', { name: 'Rückfrage des Agenten' });
  await expect(question).toContainText('Soll die Begrüßung auf Deutsch sein?');
  await question.getByRole('button', { name: 'Antwort schreiben' }).click();
  await expect(panel.getByLabel('Rückfrage beantworten')).toBeFocused();
  // The comment box reaches the waiting agent as well.
  await panel.getByLabel('Rückfrage beantworten').fill('Ja.');
  await panel.getByRole('button', { name: 'Senden' }).click();
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  await expect(runs.getByRole('link', { name: /Lauf 2.*Erfolgreich/ })).toBeVisible();

  // Finished work is never restarted by the main button, only on purpose.
  await expect(panel.getByRole('button', { name: 'Lauf starten' })).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Übersicht' }).click();
  await panel.locator('summary').filter({ hasText: 'Weitere Optionen' }).click();
  await panel.getByRole('button', { name: 'Noch einmal von vorne starten' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await panel.getByRole('tab', { name: /Läufe/ }).click();
  await expect(runs.getByRole('link', { name: /Lauf 3.*Wartet auf Antwort/ })).toBeVisible();
  const cancel = async () => {
    await runs.getByRole('button', { name: 'Lauf abbrechen' }).click();
    await page
      .getByRole('dialog', { name: 'Aktion bestätigen' })
      .getByRole('button', { name: 'Bestätigen', exact: true })
      .click();
  };
  await cancel();
  await expect(runs.getByRole('link', { name: /Lauf 3.*Abgebrochen/ })).toBeVisible();

  // The daily limit of three runs per card is explained. Rework (run 2) does not count.
  await runs.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(runs.getByRole('link', { name: /Lauf 4.*Wartet auf Antwort/ })).toBeVisible();
  await cancel();
  await expect(runs.getByRole('link', { name: /Lauf 4.*Abgebrochen/ })).toBeVisible();
  await runs.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(runs.getByRole('alert')).toContainText('Tageslimit erreicht');
});

test('pause the automation, change limits and create a runner token', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/settings');
  const pause = page.getByRole('switch', { name: /Automatik pausieren/ });
  await pause.click();
  await expect(pause).toBeChecked();
  await page.getByLabel('Tagesbudget (USD)').fill('12.5');
  await page.getByRole('button', { name: 'Limits speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Tagesbudget (USD)')).toHaveValue('12.5');

  await page.locator('#settings-runners summary').first().click();
  await expect(page.getByRole('listitem', { name: 'Eingebaut' })).toContainText('Online');
  await page.getByText('Manueller Zugang und API-Token').click();
  await page.getByLabel('Name des Runners').fill('Laptop');
  const scope = page.getByRole('combobox', { name: 'Projektzugriff' });
  await scope.selectOption({ label: 'Alle Projekte' });
  await expect(page.getByRole('button', { name: 'Token erzeugen' })).toBeDisabled();
  const project = await scope.locator('option:not(:disabled)').first().getAttribute('value');
  expect(project).toBeTruthy();
  await scope.selectOption(project!);
  await page.getByRole('button', { name: 'Token erzeugen' }).click();
  await expect(page.getByText(/runner install.*--manual-token/)).toBeVisible();
  await expect(page.getByText(/RUNLANE_RUNNER_TOKEN=/)).toHaveCount(0);
  await expect(page.getByText('Token wird einmalig angezeigt', { exact: false })).toBeVisible();
  expect(page.url()).not.toContain('rl_');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Token „Laptop“ widerrufen' }).click();
  await page
    .getByRole('dialog', { name: 'Aktion bestätigen' })
    .getByRole('button', { name: 'Bestätigen', exact: true })
    .click();
  await expect(page.getByRole('button', { name: /widerrufen/ })).toHaveCount(0);

  await page.goto('/projects/lauf');
  await expect(page.getByRole('link', { name: 'Automatik pausiert' })).toBeVisible();
  // Other specs expect a running automation.
  await page.request.patch('/api/automation', { data: { paused: false, daily_budget_usd: null } });
});
