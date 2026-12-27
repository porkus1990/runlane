/** Writing a status back (`rules` with `write`): which column a card goes to, and when nothing is sent. */
import { describe, expect, test } from 'vitest';
import { gitFilesInputSchema, DESCRIBE_CONFIG, type GitFilesConfig } from './config.ts';
import { appendColumn, columnForDerivedValue, parseDocument } from './document.ts';
import { PERSONAL_COCKPIT_PRESET } from './presets.ts';

const config = gitFilesInputSchema.parse({
  ...DESCRIBE_CONFIG,
  preset: 'personal-cockpit',
}) as GitFilesConfig;

const board = (...titles: string[]) =>
  parseDocument(
    JSON.stringify({ columns: titles.map((title, i) => ({ id: `c${i}`, title })), cards: [] }),
  );

const place = (titles: string[], value: string, column?: string) =>
  columnForDerivedValue(
    board(...titles),
    config,
    'role',
    value,
    column === undefined ? null : { id: 'x', column },
  );

describe('the column for a written status', () => {
  test('a card stays where its column already gives the value', () => {
    expect(place(['Offen', 'Als Nächstes'], 'todo', 'c1')).toMatchObject({ id: 'c1' });
    expect(place(['Erledigt', 'Erledigt (mit Beleg)'], 'done', 'c1')).toMatchObject({ id: 'c1' });
  });

  test('"todo" never lands in a column that only sounds finished or busy', () => {
    const titles = ['Fertig', 'Läuft', 'Entschieden', 'Gebaut und getestet', 'Rechtliches'];
    expect(place(titles, 'todo', 'c0')).toBeNull();
    expect(place([...titles, 'Offen für Claude'], 'todo', 'c0')).toMatchObject({ id: 'c5' });
  });

  test('a missing "done" column is added, other values without a column are not sent', () => {
    expect(place(['Offen'], 'done')).toEqual({ create: 'Erledigt' });
    expect(place(['Offen'], 'backlog')).toBeNull();
    expect(place(['Offen'], 'waiting')).toBeNull();
    const doc = board('Offen');
    doc.root['columns'] = [{ id: 'erledigt', title: 'Offen' }];
    expect(appendColumn(doc, config, 'Erledigt')).toBe('erledigt-2');
  });

  test('a stored source without the newer write options gets them from its preset', () => {
    const stored = gitFilesInputSchema.parse({
      ...DESCRIBE_CONFIG,
      preset: 'personal-cockpit',
      mapping: {
        ...PERSONAL_COCKPIT_PRESET.mapping,
        derived: {
          role: { ...PERSONAL_COCKPIT_PRESET.mapping.derived.role, write: { path: 'column' } },
        },
      },
    }) as GitFilesConfig;
    const role = stored.mapping.derived['role'];
    expect(role?.kind === 'rules' && role.write?.create).toEqual({ done: 'Erledigt' });
  });
});

describe('a stored source with the older text settings', () => {
  test('leaves out every key that has a place of its own and drops the group line', () => {
    const stored = gitFilesInputSchema.parse({
      ...DESCRIBE_CONFIG,
      preset: 'personal-cockpit',
      mapping: {
        ...config.mapping,
        derived: {
          ...config.mapping.derived,
          text: {
            kind: 'text',
            sections: [],
            rest: {
              title: 'Aus dem Cockpit',
              exclude: ['id', 'column', 'title', 'priority', 'evidence', 'source'],
              groupLabel: 'Gruppe im Cockpit',
            },
          },
        },
      },
    }) as GitFilesConfig;
    const rule = stored.mapping.derived['text'];
    expect(rule?.kind).toBe('text');
    if (rule?.kind !== 'text') return;
    expect(rule.rest?.groupLabel).toBeUndefined();
    expect(rule.rest?.exclude).toEqual(
      expect.arrayContaining(['updated', 'attention', 'wer', 'wann', 'check', 'runlane_card']),
    );
  });
});
