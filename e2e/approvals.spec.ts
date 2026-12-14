/**
 * AP 3.1: a run asks to send a mail, the owner changes and approves it on a phone, the next run
 * continues. The fake executor asks the server like the plugin gateway does.
 */
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn, viewport: { width: 360, height: 780 } });

test('a mail is approved with one tap after a change', async ({ page }) => {
  const script = {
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
  };
  const post = async (url: string, data: object) => {
    const response = await page.request.post(`/api${url}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { columns } = await post('/projects', { slug: 'mail', name: 'Mail' });
  const { card } = await post('/projects/mail/cards', {
    column_id: columns[0].id,
    title: 'Max schreiben',
    body: '```werkbank-fake\n' + JSON.stringify(script) + '\n```',
    kind: 'action',
    agent_config: { executor: 'fake' },
  });
  await post(`/cards/${card.ref}/runs`, {});

  await page.goto('/approvals');
  const item = page.getByRole('article', { name: `${card.ref}: gmail.send` });
  await expect(item.getByText('max@example.org')).toBeVisible();
  await expect(item.getByText('Bis dann.')).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await item.getByRole('button', { name: 'Ändern' }).click();
  await item.getByLabel('Betreff').fill('Freitag');
  await item.getByRole('button', { name: 'Geändert freigeben' }).click();
  // The next run makes the changed call, which is now allowed only for the changed one; the
  // script still asks for the old one, so a new request appears.
  const pending = async () => {
    const response = await page.request.get(`/api/approvals?card=${card.ref}&status=pending`);
    return (await response.json()).approvals.map(
      (a: { request: { input: { subject: string } } }) => a.request.input.subject,
    );
  };
  await expect.poll(pending).toEqual(['Donnerstag']);
  await expect(item.getByText('Donnerstag')).toBeVisible();
  await item.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(item).toBeHidden();

  await page.goto(`/projects/mail/${card.ref}`);
  const panel = page.getByRole('region', { name: 'Freigaben' });
  await panel.getByText('2 erledigte Freigaben').click();
  await expect(panel.getByText('Freitag')).toBeVisible();
});
