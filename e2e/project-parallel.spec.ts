/** Concurrent runs of a project: a waiting card says why, the owner changes the limit there. */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });

const body = 'Warten.\n\n```runlane-fake\n{"steps":[{"sleep_ms":120000}]}\n```';

test('raise the project limit from a waiting card', async ({ page }) => {
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`/api${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await post('/projects', { slug: 'para', name: 'Parallel' });
  await post('/projects/para/repos', {
    provider: 'local',
    name: 'para',
    local_path: createRepo('project-parallel'),
  });
  const card = async (title: string) =>
    (
      await post('/projects/para/cards', {
        column_id: columns[1].id,
        title,
        body,
        agent_config: { executor: 'fake' },
      })
    ).card;
  const first = await card('Suche beschleunigen');
  const second = await card('Export prüfen');
  const run = async (id: string) =>
    (await (await page.request.get(`/api/cards/${id}/runs`)).json()).runs.at(-1);
  await post(`/cards/${first.id}/runs`, {});
  await expect.poll(async () => (await run(first.id)).status).toBe('running');
  await post(`/cards/${second.id}/runs`, {});

  try {
    await page.goto('/tasks/para/PARA-2');
    await expect(page.locator('.tk-cap')).toHaveText('Wartet auf PARA-1 (Projektgrenze 1)');
    await expect(page.locator('.tk-cap')).toBeVisible();
    await page.getByRole('tab', { name: /Läufe/ }).click();
    await page.getByRole('button', { name: 'Projektgrenze ändern' }).click();
    const dialog = page.getByRole('dialog', { name: 'Projekt-Einstellungen' });
    await dialog.getByLabel('Gleichzeitige Läufe in diesem Projekt').fill('2');
    await dialog.getByRole('button', { name: 'Grenze speichern' }).click();
    await expect(dialog.getByText('Gespeichert.')).toBeVisible();
    await expect.poll(async () => (await run(second.id)).status).toBe('running');
    expect((await run(first.id)).status).toBe('running');
  } finally {
    for (const id of [first.id, second.id]) {
      await page.request.post(`/api/runs/${(await run(id)).id}/cancel`, { data: {} });
    }
  }
});
