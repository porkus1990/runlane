/** Files on a card: paste, pick and delete them; the fake agent finds them in its work folder. */
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { createRepo } from './support/repo.ts';

test.use({ storageState: signedIn });

/** A 1x1 PNG. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

test('paste a screenshot, attach files and let a run read them', async ({ page }) => {
  const api = async (path: string, data?: object) => {
    const response = data
      ? await page.request.post(`/api${path}`, { data })
      : await page.request.get(`/api${path}`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const repo = createRepo('anhaenge');
  const { columns } = await api('/projects', { slug: 'anh', name: 'Anhangprojekt' });
  await api('/projects/anh/repos', { provider: 'local', name: 'anh', local_path: repo });
  const script = {
    steps: [{ read: '.runlane-attachments/image.png' }, { write: 'fertig.txt', content: 'ok\n' }],
  };
  await api('/projects/anh/cards', {
    column_id: columns[1].id,
    title: 'Darstellungsfehler beheben',
    body: `Siehe Bild.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
  });

  await page.goto('/projects/anh/ANH-1');
  const files = page.getByRole('region', { name: 'Anhänge' });
  await expect(files.getByRole('button', { name: 'Datei anhängen' })).toBeVisible();
  // A screenshot from the clipboard, wherever the focus is.
  await page.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  }, PNG);
  const preview = files.getByRole('img', { name: 'image.png' });
  await expect(preview).toBeVisible();
  await expect
    .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);

  await files.locator('input[type=file]').setInputFiles([
    { name: 'protokoll.log', mimeType: 'text/plain', buffer: Buffer.from('Fehler in Zeile 3\n') },
    { name: 'seite.png', mimeType: 'image/png', buffer: Buffer.from('<!DOCTYPE html><p>x') },
  ]);
  await expect(files.getByRole('link', { name: 'protokoll.log herunterladen' })).toBeVisible();
  await expect(files.getByRole('alert')).toContainText('seite.png: Dieser Dateityp');
  const download = page.waitForEvent('download');
  await files.getByRole('link', { name: 'protokoll.log herunterladen' }).click();
  expect((await download).suggestedFilename()).toBe('protokoll.log');

  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

  await files.getByRole('button', { name: 'protokoll.log löschen' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Löschen' }).click();
  await expect(files.getByRole('link', { name: 'protokoll.log herunterladen' })).toHaveCount(0);

  const { run } = await api('/cards/ANH-1/runs', {});
  await expect
    .poll(async () => (await api(`/runs/${run.id}`)).run.status, { timeout: 20_000 })
    .toBe('succeeded');
  const { events } = await api(`/runs/${run.id}/events`);
  expect(JSON.stringify(events)).toContain('gelesen .runlane-attachments/image.png: 70 Bytes');
  const { run: done } = await api(`/runs/${run.id}`);
  const names = execFileSync('git', ['-C', repo, 'log', '--all', '--name-only', '--format='], {
    encoding: 'utf8',
  });
  expect(done.result.files_changed).toEqual(['fertig.txt']);
  expect(names).not.toContain('runlane-attachments');
});
