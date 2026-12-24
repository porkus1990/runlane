/** Hints to a working agent: waiting, withdrawn, redirected at once and followed up afterwards. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });

const script = { steps: [{ message: 'Ich beginne mit der Übersicht.' }, { sleep_ms: 8000 }] };

test('give a working agent a hint, now and for afterwards', async ({ page }) => {
  const api = async (path: string, data: object) => {
    const response = await page.request.post(`/api${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await api('/projects', { slug: 'hinweis', name: 'Hinweisprojekt' });
  await api('/projects/hinweis/repos', {
    provider: 'local',
    name: 'hinweis',
    local_path: createRepo('hinweis'),
  });
  const { card } = await api('/projects/hinweis/cards', {
    column_id: columns[1].id,
    title: 'Übersicht bauen',
    body: `Baue die Übersicht.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });
  const { run } = await api(`/cards/${card.ref}/runs`, {});

  await page.goto(`/runs/${run.id}`);
  const field = page.getByRole('textbox', { name: 'Hinweis an den Agenten' });
  const waiting = page.getByRole('region', { name: 'Wartende Hinweise' });
  const now = page.getByRole('button', { name: 'Jetzt umsteuern' });
  await expect(page.getByText('Ich beginne mit der Übersicht.').first()).toBeVisible();

  await field.fill('Doch nicht nötig');
  await page.getByRole('button', { name: 'Danach berücksichtigen' }).click();
  await expect(waiting).toContainText('Doch nicht nötig');
  await expect(field).toHaveValue('');
  await waiting.getByRole('button', { name: /zurückziehen/ }).click();
  await expect(waiting).toBeHidden();

  // With the keyboard alone.
  await field.fill('Nimm eine Tabelle');
  await field.press('Tab');
  await page.keyboard.press('Tab');
  await expect(now).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(new RegExp(run.id));
  await expect(page.getByRole('heading', { name: 'Lauf 2: Übersicht bauen' })).toBeVisible();

  // On the task the field sits below the run actions, which stay single.
  const here = page.url();
  await page.goto(`/tasks/hinweis/${card.ref}?edit=true`);
  await page.getByRole('tab', { name: /Läufe/ }).click();
  await expect(field).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unterbrechen' })).toHaveCount(1);
  await page.goto(here);

  await field.fill('Danach noch die Summen');
  await page.getByRole('button', { name: 'Danach berücksichtigen' }).click();
  await expect(waiting).toContainText('Danach noch die Summen');
  await page.reload();
  await expect(waiting).toContainText('Danach noch die Summen');

  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/cards/${card.ref}/runs`);
        const { runs } = (await response.json()) as { runs: { status: string }[] };
        return runs.map((r) => r.status).slice(0, 2);
      },
      { timeout: 30_000 },
    )
    .toEqual(['cancelled', 'succeeded']);
  const response = await page.request.get(`/api/cards/${card.ref}/runs`);
  expect((await response.json()).runs).toHaveLength(3);
});
