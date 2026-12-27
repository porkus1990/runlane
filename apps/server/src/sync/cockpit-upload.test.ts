/**
 * The upload alias (SY-8) must give the same cards as the former Cockpit import. The reference implementation of
 * the former import stays in the plugin folder, only for this comparison. All data is invented.
 */
import { describe, expect, test } from 'vitest';
import { parseBoards as reference } from '../../../../plugins/personal-cockpit/src/boards.ts';
import { parseBoards } from './cockpit-upload.ts';

const board = {
  title: 'Gartenplaner',
  summary: 'App für Beete',
  columns: [
    { id: 'tech', title: 'Technik' },
    { id: 'ask', title: 'Entscheidungen' },
    { id: 'wait', title: 'Wartet auf dich' },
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
      attention: 'rot',
      updated: '2026-12-01',
    },
    { id: 'gp-2', column: 'tech', title: 'Konto anlegen', wer: 'Alex kurz', priority: 'niedrig' },
    { id: 'gp-3', column: 'done', title: 'Logo', wer: 'Alex' },
    { id: 'gp-1', column: 'tech', title: 'Doppelte Kennung' },
    { id: 'gp-4', column: 'tech' },
    { id: 'gp-5', column: 'ask', title: 'Hosting wählen', wer: 'Codex' },
    { id: 'gp-6', column: 'wait', title: 'Antwort abwarten' },
    { id: 'gp-7', column: 'tech', title: 'Später', wann: 'zum Start', wer: 'offen' },
    {
      id: 'gp-8',
      column: 'unknown',
      title: 'Ohne Gruppe',
      evidence: ['a', 'b'],
      priority: 'komisch',
    },
    {
      id: 7,
      column: 'tech',
      title: 'Numerische Kennung',
      wer: 'Zoë kurz',
      check: 'ok',
      type: 'technik',
    },
    { column: 'tech', title: 'Ohne Kennung' },
    {
      id: 'gp-9',
      column: 'tech',
      title: 'Mehrzeilig',
      evidence: 'Zeile 1\nZeile 2',
      wer: 'Claude kurz',
    },
  ],
};

const files = [
  { name: 'Garten.json', content: JSON.stringify(board) },
  { name: 'overview.json', content: '{"projects":[]}' },
  { name: 'kaputt.json', content: '{' },
  { name: 'garten.json', content: JSON.stringify(board) },
  { name: 'Über App_2.json', content: JSON.stringify({ ...board, title: 'Zweites', cards: [] }) },
];

describe('upload alias equals the former import', () => {
  test('boards, cards, roles, kinds, priorities, labels, texts and fields are identical', () => {
    // Since the preset keeps every field with a place of its own out of the text, the former text has more lines.
    const former = reference(files);
    for (const board of former.boards)
      for (const card of board.cards)
        card.body = card.body
          .replace(/\n- (Gruppe im Cockpit|updated|attention|wer|wann|check|runlane_card): .*/g, '')
          .replace(/(\n\n)?## Aus dem Cockpit\n(?=\n## |$)/g, '');
    expect(parseBoards(files)).toEqual(former);
  });

  test('a board with no columns still imports', () => {
    const bare = [
      {
        name: 'x.json',
        content: JSON.stringify({ title: 'X', cards: [{ id: '1', title: 'Eins' }] }),
      },
    ];
    expect(parseBoards(bare)).toEqual(reference(bare));
  });
});
