import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });
test('a draft uses the selected agent on both task links and for the next run', async ({
  page,
}) => {
  const project = await page.request.post('/api/projects', {
    data: { name: 'Werkstatt', slug: 'werkstatt' },
  });
  const { columns } = await project.json();
  const repo = await page.request.post('/api/projects/werkstatt/repos', {
    data: {
      provider: 'local',
      name: 'werkstatt',
      local_path: createRepo('werkstatt'),
    },
  });
  expect(repo.ok()).toBe(true);
  const created = await page.request.post('/api/projects/werkstatt/cards', {
    data: {
      column_id: columns[0].id,
      title: 'Werkzeuge sortieren',
      kind: 'code',
      body: '## Ziele\n\n- Werkzeuge nach Größe sortieren',
      agent_config: { executor: 'claude-code', model: 'sonnet', profile: 'developer' },
    },
  });
  const { card } = await created.json();
  await page.goto('/tasks/werkstatt/' + card.ref);
  await expect(page.getByRole('heading', { name: 'Ziele' })).toBeVisible();
  const agent = page.getByRole('combobox', { name: 'Agent', exact: true });
  await expect(agent).toHaveValue('claude-code');
  await agent.selectOption('codex-cli');
  await expect(agent).toHaveValue('codex-cli');
  await page.reload();
  await expect(agent).toHaveValue('codex-cli');
  const stored = await (await page.request.get('/api/cards/' + card.ref)).json();
  expect(stored.card.agent_config).toMatchObject({ executor: 'codex-cli', profile: 'developer' });
  expect(stored.card.agent_config.model).toBeUndefined();
  await page.goto('/projects/werkstatt/' + card.ref);
  await expect(page).toHaveURL(/\/projects\/werkstatt\/WERKSTATT-1$/);
  await expect(page.getByRole('dialog', { name: card.ref })).toBeVisible();
  await expect(agent).toHaveValue('codex-cli');
  await agent.selectOption('claude-code');
  await expect(agent).toHaveValue('claude-code');
  await page.goto('/tasks/werkstatt/' + card.ref);
  await expect(agent).toHaveValue('claude-code');
  await agent.selectOption('codex-cli');
  await expect(agent).toHaveValue('codex-cli');
  await page.goto('/projects/werkstatt/' + card.ref);
  await expect(agent).toHaveValue('codex-cli');
  const requested = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/api/cards/' + card.ref + '/runs'),
  );
  await page
    .getByRole('dialog', { name: card.ref })
    .getByRole('button', { name: /Lauf starten|In Warteschlange stellen/ })
    .click();
  const response = await requested;
  expect(response.ok(), await response.text()).toBe(true);
  const { run } = await response.json();
  expect(run.executor).toBe('codex-cli');
  if (run.status === 'queued') {
    await page.reload();
    await expect(agent).toHaveCount(0);
    await page.request.post('/api/runs/' + run.id + '/cancel');
  }
});
