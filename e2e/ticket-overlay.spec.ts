import { test, expect } from '@playwright/test';
import { signedIn } from './support/owner.ts';
test.use({ storageState: signedIn });

test('project drawer preserves the board, filters, focus and checklist Markdown', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 770 });
  const project = await page.request.post('/api/projects', {
    data: { name: 'Overlay', slug: 'overlay' },
  });
  const { columns } = await project.json();
  for (let i = 1; i <= 9; i++) {
    const response = await page.request.post('/api/projects/overlay/cards', {
      data: {
        column_id: columns[0].id,
        title: (i === 8 ? 'Sonstiges' : 'Check') + ' ' + i,
        kind: 'research',
        body: 'Text',
        acceptance: '- [ ] **Erster Schritt**\n- [x] Zweiter Schritt',
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto('/projects/overlay');
  const search = page.getByLabel('Karten suchen');
  await search.fill('Check');
  await expect(page.getByTestId('board-columns').getByRole('listitem')).toHaveCount(8);
  const tile = page.getByRole('button', { name: /Check 7/ });
  await tile.scrollIntoViewIfNeeded();
  await tile.focus();
  const list = page.locator('.lane .overflow-y-auto').first();
  const scroll = await list.evaluate((el) => el.scrollTop);
  expect(scroll).toBeGreaterThan(0);
  await tile.press('Enter');
  const panel = page.locator('dialog.tk-drawer');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAccessibleName('OVERLAY-7');
  await expect(page.locator('[aria-current=true]').filter({ hasText: 'Check 7' })).toHaveCount(1);
  await panel.getByRole('button', { name: 'Vergrößern' }).click();
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(1440);
  await panel.getByRole('button', { name: 'Verkleinern' }).click();
  await panel.getByLabel('Kommentar schreiben').fill('Entwurf für Ticket 7');
  await panel.getByRole('button', { name: 'Nächstes Ticket' }).click();
  await expect(panel).toHaveAccessibleName('OVERLAY-9');
  await expect(panel.getByLabel('Kommentar schreiben')).toHaveValue('');
  await panel.getByRole('button', { name: 'Vorheriges Ticket' }).click();
  await expect(panel.getByLabel('Kommentar schreiben')).toHaveValue('Entwurf für Ticket 7');
  await expect(panel).toHaveAccessibleName('OVERLAY-7');
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().endsWith('/cards/OVERLAY-7') && r.ok(),
  );
  const firstStep = panel.getByRole('checkbox', { name: /Erster Schritt/ });
  await firstStep.focus();
  await page.keyboard.press('Space');
  await saved;
  await expect(firstStep).toBeChecked();
  // The list keeps its elements, so the keyboard position survives saving.
  await expect(firstStep).toBeFocused();
  await expect(panel.getByText('2 von 2')).toBeVisible();
  expect((await (await page.request.get('/api/cards/OVERLAY-7')).json()).card.acceptance).toBe(
    '- [x] **Erster Schritt**\n- [x] Zweiter Schritt',
  );
  await panel.getByRole('tab', { name: 'Aktivität' }).click();
  await expect(panel.getByRole('tabpanel').getByRole('listitem').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // The filter is part of the address, so closing the card returns to it.
  await expect(page).toHaveURL(/\/projects\/overlay\?q=Check$/);
  await expect(search).toHaveValue('Check');
  await expect(tile).toBeFocused();
  expect(await list.evaluate((el) => el.scrollTop)).toBe(scroll);
  await tile.click();
  await expect(panel).toBeVisible();
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await page.goForward();
  await expect(panel).toBeVisible();
  await page.mouse.click(100, 300);
  await expect(panel).toHaveCount(0);
});

test('workspace ticket URLs survive reload and close to the filtered board on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const project = await page.request.post('/api/projects', {
    data: { name: 'Slide', slug: 'slide' },
  });
  const { columns } = await project.json();
  await page.request.post('/api/projects/slide/cards', {
    data: { title: 'Mobil testen', body: 'Details', column_id: columns[0].id },
  });
  // The old link with a project leads to its board.
  await page.goto('/board?project=slide');
  await expect(page).toHaveURL(/projects\/slide$/);
  await page
    .getByRole('button', { name: /Mobil testen/ })
    .first()
    .click();
  const panel = page.getByRole('dialog', { name: 'SLIDE-1' });
  await expect(panel).toBeVisible();
  await page.reload();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('combobox', { name: 'Agent', exact: true })).toBeInViewport();
  await expect(panel.getByRole('combobox', { name: 'Modell', exact: true })).toBeInViewport();
  expect(await panel.evaluate((el) => el.clientWidth)).toBe(390);
  await panel.getByRole('button', { name: 'Schließen', exact: true }).click();
  await expect(page).toHaveURL(/projects\/slide$/);
  await expect(page.getByRole('button', { name: /Mobil testen/ }).first()).toBeVisible();
});

test('ticket chooses a repository and preserves the override on reload', async ({ page }) => {
  const create = async (path: string, data: object) => {
    const response = await page.request.post('/api/projects' + path, { data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const { columns } = await create('', { name: 'Routing', slug: 'routing' });
  const { repo } = await create('/routing/repos', {
    name: 'site',
    provider: 'github',
    owner: 'example',
  });
  await create('/routing/repos', { name: 'site-app', provider: 'github', owner: 'example' });
  await create('/routing/cards', {
    title: 'Mobile test',
    body: 'Check site-app',
    column_id: columns[0].id,
  });
  await page.goto('/board?project=routing&ticketProject=routing&ticket=ROUTING-1');
  await expect(page).toHaveURL(/projects\/routing\/ROUTING-1$/);
  const panel = page.locator('dialog.tk-drawer .tk-repo');
  await expect(panel.locator('.tk-value')).toContainText('site-app');
  const select = panel.getByRole('combobox', { name: 'Repository' });
  await select.selectOption(repo.id);
  await expect(select).toHaveValue(repo.id);
  await page.reload();
  await expect(select).toHaveValue(repo.id);
  await select.selectOption('');
  await expect(panel.locator('.tk-value')).toContainText('site-app');
});
