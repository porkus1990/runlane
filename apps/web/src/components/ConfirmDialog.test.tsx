import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import i18next from '../i18n/index.ts';

await i18next.changeLanguage('de');
import { ConfirmDialog } from './ConfirmDialog.tsx';

const noop = vi.fn();

test('destructive confirmations are an alertdialog described by their message', () => {
  const html = renderToString(
    <ConfirmDialog destructive message="Wirklich löschen?" onConfirm={noop} onCancel={noop} />,
  );
  expect(html).toContain('role="alertdialog"');
  expect(html).toMatch(/aria-describedby="([^"]+)"/);
  const id = /aria-describedby="([^"]+)"/.exec(html)![1];
  expect(html).toContain(`id="${id}"`);
  expect(html).toContain('Wirklich löschen?');
});

test('plain confirmations are a dialog; cancel is the focus target', () => {
  const html = renderToString(
    <ConfirmDialog message="Rolle ändern?" onConfirm={noop} onCancel={noop} />,
  );
  expect(html).not.toContain('role="alertdialog"');
  expect(html).toMatch(/data-autofocus[^>]*>Abbrechen/);
});

test('the confirm button can be disabled until a required input is correct', () => {
  const html = renderToString(
    <ConfirmDialog destructive confirmDisabled message="x" onConfirm={noop} onCancel={noop} />,
  );
  expect(html).toMatch(/disabled=""[^>]*>Bestätigen/);
});
