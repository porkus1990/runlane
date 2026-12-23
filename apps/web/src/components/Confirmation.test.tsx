import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import i18next from '../i18n/index.ts';

await i18next.changeLanguage('de');
import { ConfirmationDialog } from './Confirmation.tsx';

const noop = vi.fn();

test('destructive confirmations are an alertdialog described by their message', () => {
  const html = renderToString(
    <ConfirmationDialog destructive message="Wirklich löschen?" onConfirm={noop} onCancel={noop} />,
  );
  expect(html).toContain('role="alertdialog"');
  const id = /aria-describedby="([^"]+)"/.exec(html)![1];
  expect(html).toContain(`id="${id}"`);
  expect(html).toContain('Wirklich löschen?');
});

test('plain confirmations are a dialog; cancel is the focus target', () => {
  const html = renderToString(
    <ConfirmationDialog message="Rolle ändern?" onConfirm={noop} onCancel={noop} />,
  );
  expect(html).not.toContain('role="alertdialog"');
  expect(html).toMatch(/data-autofocus[^>]*>Abbrechen/);
});

test('own title, label and content; the button waits for the required input', () => {
  const html = renderToString(
    <ConfirmationDialog
      destructive
      title="Mitglied entfernen"
      confirmLabel="Endgültig entfernen"
      confirmDisabled
      message="x"
      onConfirm={noop}
      onCancel={noop}
    >
      <input aria-label="E-Mail" />
    </ConfirmationDialog>,
  );
  expect(html).toContain('Mitglied entfernen');
  expect(html).toContain('aria-label="E-Mail"');
  expect(html).toMatch(/disabled=""[^>]*>Endgültig entfernen/);
});
