import { describe, expect, test } from 'vitest';
import { parseBoards, roleOf, toSlug } from './boards.ts';

// Invented data in the format of the cockpit boards.
const board = {
  title: 'Gartenplaner',
  summary: 'App für Beete',
  columns: [
    { id: 'tech', title: 'Technik' },
    { id: 'ask', title: 'Entscheidungen' },
    { id: 'done', title: 'Erledigt (Juni)' },
  ],
  cards: [
    {
      id: 'gp-1',
      column: 'tech',
      title: 'Sortierung der Beete',
      type: 'technik',
      priority: 'hoch',
      wer: 'Claude',
      evidence: 'Liste springt beim Speichern',
      source: 'src/beete.ts',
      check: 'nicht geprüft',
    },
    { id: 'gp-2', column: 'tech', title: 'Konto anlegen', wer: 'Alex kurz' },
    { id: 'gp-3', column: 'done', title: 'Logo', wer: 'Alex' },
    { id: 'gp-1', column: 'tech', title: 'Doppelte Kennung' },
    { id: 'gp-4', column: 'tech' },
  ],
};

describe('parseBoards', () => {
  test('maps cards, keeps evidence and source', () => {
    const { boards } = parseBoards([{ name: 'Garten.json', content: JSON.stringify(board) }]);
    expect(boards[0]).toMatchObject({
      slug: 'garten',
      name: 'Gartenplaner',
      description: 'App für Beete',
    });
    expect(boards[0]!.cards.map((c) => [c.key, c.role, c.kind])).toEqual([
      ['garten/gp-1', 'todo', 'code'],
      ['garten/gp-2', 'waiting', 'action'],
      ['garten/gp-3', 'done', 'action'],
    ]);
    const first = boards[0]!.cards[0]!;
    expect(first).toMatchObject({
      priority: 'hoch',
      labels: ['cockpit', 'technik', 'nicht geprüft'],
      fields: {
        evidence: 'Liste springt beim Speichern',
        source: 'src/beete.ts',
        wer: 'Claude',
      },
    });
    expect(first.body).toContain('## Woran erkannt\n\nListe springt beim Speichern');
    expect(first.body).toContain('## Quelle\n\nsrc/beete.ts');
    expect(first.body).toContain('- Gruppe im Cockpit: Technik');
  });

  test('ignores other files', () => {
    const parsed = parseBoards([
      { name: 'overview.json', content: '{"projects":[]}' },
      { name: 'kaputt.json', content: '{' },
    ]);
    expect(parsed.boards).toEqual([]);
    expect(parsed.ignored.map((i) => i.reason)).toEqual(['invalid_json', 'no_board']);
  });

  test('roles and slugs', () => {
    expect(roleOf({ wer: 'Alex' }, 'Technik')).toBe('waiting');
    expect(roleOf({ wer: 'Zoë kurz' }, 'Technik')).toBe('waiting');
    expect(roleOf({ wer: 'Codex' }, 'Technik')).toBe('todo');
    expect(roleOf({ wer: 'Claude kurz' }, 'Technik')).toBe('todo');
    expect(roleOf({ wer: 'offen' }, 'Technik')).toBe('todo');
    expect(roleOf({}, 'Wartet auf dich')).toBe('waiting');
    expect(roleOf({ wann: 'zum Start' }, 'Technik')).toBe('backlog');
    expect(toSlug('Über App_2.json')).toBe('ueber-app-2');
    expect(toSlug('3d.json')).toBe('p-3d');
  });
});
