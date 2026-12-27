/**
 * SY-10a: sync sources, discovered boards and project links in the browser. The server registers the in-memory
 * fake connector `fake` with three invented boards when `RUNLANE_E2E_FAKE_SYNC=1` (set in `playwright.config.ts`,
 * module `apps/server/src/modules/sync-e2e-fake.ts`).
 */
import { expect, test, type Page } from '@playwright/test';
import { scanA11y } from './support/a11y.ts';
import { signedIn } from './support/owner.ts';

test.use({ storageState: signedIn });

async function clean(page: Page, label: string) {
  expect(await scanA11y(page), label).toEqual([]);
}

test('source, discovery, three boards into two new and one existing project, dry run, sync', async ({
  page,
}) => {
  // An existing project and an access connection (the fake token is invented).
  const existing = await page.request.post('/api/projects', {
    data: { name: 'Bestand', slug: 'bestand' },
  });
  expect(existing.ok()).toBe(true);
  const connection = await page.request.post('/api/connections', {
    data: { type: 'github', name: 'Fake-Zugang', config: {}, secret: 'fake-sync-token-1234567890' },
  });
  expect(connection.ok()).toBe(true);

  await page.goto('/settings#settings-sync-sources');
  const section = page.getByRole('heading', { name: 'Quellen für den Abgleich' });
  await expect(section).toBeVisible();
  await expect(page.getByText('Noch keine Quelle angelegt.')).toBeVisible();

  // Create the source: the form comes from the JSON Schema of the connector.
  await page.getByRole('button', { name: 'Quelle hinzufügen' }).click();
  const form = page.getByRole('dialog', { name: 'Quelle hinzufügen' });
  await expect(form.getByLabel(/pageSize/)).toHaveValue('50');
  await form.getByLabel('Name der Quelle').fill('Fake-System');
  await form.getByLabel(/pageSize/).fill('abc');
  await form.getByRole('button', { name: 'Quelle speichern' }).click();
  await expect(form.getByText('Bitte eine Zahl eingeben.')).toBeVisible();
  await form.getByLabel(/pageSize/).fill('50');
  await form.getByLabel('Zugangsverbindung').selectOption({ label: 'Fake-Zugang (github)' });
  await clean(page, 'source form');
  await form.getByRole('button', { name: 'Quelle speichern' }).click();

  const source = page.getByRole('listitem', { name: 'Fake-System' });
  await expect(source).toBeVisible();
  await expect(source).toContainText('Aktiv');
  await expect(source).toContainText('Noch kein Lauf');

  // Discover the boards of the source.
  await source.getByRole('button', { name: 'Jetzt erkennen' }).click();
  await expect(
    source.getByRole('listitem', { name: /Fake Alpha/ }).or(source.getByText('Fake Alpha')),
  ).toBeVisible();
  await expect(source.getByText('Fake Beta')).toBeVisible();
  await expect(source.getByText('Fake Gamma')).toBeVisible();
  await expect(source).toContainText('3 erkannt, 0 verknüpft');

  // Select all three, choose a target per board.
  await source.getByRole('checkbox', { name: 'Alle auswählbaren Boards auswählen' }).check();
  await expect(source.getByText('3 ausgewählt')).toBeVisible();
  await source.getByLabel('Profil: Fake Alpha').selectOption('standard');
  await source.getByLabel('Ziel: Fake Gamma').selectOption('existing');
  // A missing project is refused before anything is sent.
  await source.getByRole('button', { name: 'Ausgewählte verbinden' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'kein Projekt gewählt' })).toBeVisible();
  await source.getByLabel('Projekt: Fake Gamma').selectOption({ label: 'Bestand' });
  await clean(page, 'boards');
  await source.getByRole('button', { name: 'Ausgewählte verbinden' }).click();

  const result = source.getByRole('status').filter({ hasText: 'Ergebnis' });
  await expect(result).toContainText(
    '„Fake Alpha“ wurde als neues Projekt „fake-alpha“ verbunden.',
  );
  await expect(result).toContainText('„Fake Beta“ wurde als neues Projekt „fake-beta“ verbunden.');
  await expect(result).toContainText('„Fake Gamma“ wurde mit dem Projekt „bestand“ verbunden.');
  await expect(source).toContainText('3 erkannt, 3 verknüpft');

  // The project shows the link; the first sync waits for the dry run.
  await page.goto('/projects/fake-alpha');
  await page.getByRole('button', { name: 'Synchronisierung' }).click();
  const dialog = page.getByRole('dialog', { name: 'Synchronisierung' });
  const link = dialog.getByRole('listitem', { name: 'Fake Alpha' });
  await expect(link).toContainText('Quelle: Fake-System');
  await expect(link).toContainText('Nur hereinholen');
  await expect(link).toContainText('Runlane führt (empfohlen)');
  await expect(link.getByRole('button', { name: 'Jetzt abgleichen' })).toBeDisabled();

  // Mapping editor: shows the profile, protects the owner-only switch.
  await link.getByRole('button', { name: 'Zuordnung bearbeiten' }).click();
  await expect(link.getByLabel('Externes Feld 1', { exact: true })).toHaveValue('title');
  await expect(link.getByLabel('Statuswert 1', { exact: true })).toHaveValue('open');
  await expect(link.getByLabel('Spalte für Statuswert 1')).toHaveValue('role:todo');
  const trigger = link.getByRole('checkbox', { name: 'Spalten mit Auslöser erlauben' });
  await expect(trigger).not.toBeChecked();
  // Releasing trigger columns asks for confirmation and warns; cancelling changes nothing.
  await trigger.click();
  await expect(page.getByRole('alertdialog')).toContainText('Agentenläufe starten');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Abbrechen' }).click();
  await expect(trigger).not.toBeChecked();
  await clean(page, 'mapping editor');
  await link.getByRole('button', { name: 'Zuordnung ausblenden' }).click();

  // Dry run, then the real run.
  await link.getByRole('button', { name: 'Probelauf' }).click();
  const table = link.getByRole('table', { name: 'Geplante Änderungen im Probelauf' });
  await expect(table.getByText('Alpha eins')).toBeVisible();
  await expect(table.getByText('Alpha zwei')).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Anlegen' }).first()).toBeVisible();
  await clean(page, 'dry run');
  await link.getByRole('button', { name: 'Jetzt abgleichen' }).click();
  await expect(link.getByText('Der Abgleich wurde gestartet.')).toBeVisible();
  await expect(link).toContainText('Letzter Lauf', { timeout: 30_000 });

  await page.keyboard.press('Escape');
  await expect(page.getByText('Alpha eins').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Alpha zwei').first()).toBeVisible();

  // Deleting the link keeps the cards.
  await page.getByRole('button', { name: 'Synchronisierung' }).click();
  await page
    .getByRole('dialog', { name: 'Synchronisierung' })
    .getByRole('button', { name: 'Verknüpfung löschen' })
    .click();
  await expect(page.getByRole('alertdialog')).toContainText(
    'Die Karten bleiben im Projekt erhalten',
  );
  await page.getByRole('alertdialog').getByRole('button', { name: 'Verknüpfung löschen' }).click();
  await expect(page.getByText('Dieses Projekt ist mit keinem Board verknüpft.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Alpha eins').first()).toBeVisible();
});

test('a source can be edited and deleted after confirmation', async ({ page }) => {
  await page.goto('/settings#settings-sync-sources');
  const source = page.getByRole('listitem', { name: 'Fake-System' });
  await source.getByRole('button', { name: 'Bearbeiten' }).click();
  const form = page.getByRole('dialog', { name: 'Quelle bearbeiten' });
  await expect(form.getByLabel('Konnektor')).toBeDisabled();
  await form.getByLabel('Name der Quelle').fill('Fake umbenannt');
  await form.getByRole('button', { name: 'Quelle speichern' }).click();
  const renamed = page.getByRole('listitem', { name: 'Fake umbenannt' });
  await expect(renamed).toBeVisible();

  await renamed.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByRole('alertdialog')).toContainText(
    'Die bereits angelegten Karten bleiben erhalten',
  );
  await page.getByRole('alertdialog').getByRole('button', { name: 'Quelle löschen' }).click();
  await expect(page.getByText('Noch keine Quelle angelegt.')).toBeVisible();
  await expect(page.getByText('Alpha eins')).toHaveCount(0);
});
