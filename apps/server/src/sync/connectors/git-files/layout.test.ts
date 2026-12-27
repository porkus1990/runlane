import { describe, expect, test } from 'vitest';
import { parseDocument, serializeDocument } from './document.ts';

type Json = Record<string, unknown>;
const change = (text: string, edit: (root: Json) => void): string => {
  const doc = parseDocument(text, { keepLayout: true });
  edit(doc.root);
  return serializeDocument(doc);
};
const changed = (before: string, after: string) => {
  const old = new Set(before.split('\n'));
  return after.split('\n').filter((line) => !old.has(line));
};

const board = `{
  "title": "Board",

  "tags": ["a","b"],
  "columns": [
    {"id": "x", "title": "X"},
    {"id": "done", "title": "Done"}
  ],
  "cards": [
    {"id": "1", "column": "x", "title": "Caf\\u00e9", "steps": ["one", "two"], "n": 1.50},
    {
      "id": "2",
      "column": "x",
      "steps": [
        "one"
      ]
    },
    {"id": "3", "column": "x"}
  ]
}
`;
const cards = (root: Json) => root['cards'] as Json[];

describe('a changed board file keeps the layout of its text', () => {
  test('nothing changed: the same text', () => {
    expect(change(board, () => {})).toBe(board);
    const windows = board.replace(/\n/g, '\r\n');
    expect(change(windows, () => {})).toBe(windows);
  });

  test('one value: one line', () => {
    const next = change(board, (root) => (cards(root)[0]!['column'] = 'done'));
    expect(next).toBe(board.replace('"1", "column": "x"', '"1", "column": "done"'));
  });

  test('new keys, cards, columns and removed cards follow their neighbours', () => {
    const next = change(board, (root) => {
      cards(root)[0]!['ref'] = 'R-1';
      cards(root)[1]!['ref'] = 'R-2';
      (root['columns'] as Json[]).push({ id: 'new', title: 'New' });
      root['cards'] = [...cards(root).slice(0, 2), { id: '4', steps: ['a'] }];
    });
    expect(changed(board, next)).toEqual([
      '    {"id": "done", "title": "Done"},',
      '    {"id": "new", "title": "New"}',
      '    {"id": "1", "column": "x", "title": "Caf\\u00e9", "steps": ["one", "two"], "n": 1.50, "ref": "R-1"},',
      '      ],',
      '      "ref": "R-2"',
      '    {"id": "4", "steps": ["a"]}',
    ]);
  });

  test('an entry at the start of a log, the oldest one cut off', () => {
    const log =
      '{\n  "entries": [\n    {"at": 2, "what": "b"},\n    {"at": 1, "what": "a"}\n  ]\n}\n';
    const next = change(log, (root) => {
      const entries = root['entries'] as Json[];
      entries.unshift({ at: 3, what: 'c' });
      root['entries'] = entries.slice(0, 2);
    });
    expect(next).toBe(
      '{\n  "entries": [\n    {"at": 3, "what": "c"},\n    {"at": 2, "what": "b"}\n  ]\n}\n',
    );
  });

  test('always reads back as the changed document, whatever the layout', () => {
    const samples = [
      '{}',
      '{"cards":[]}',
      '{ "cards" : [ 1 , {"a":{}} , [ ] ] }',
      '{\n\t"cards": [\n\t\t{"a": "\\"}{,", "b": null}\n\t]\n}',
      '{"a":1,"a":2,"cards":[{"id":1}]}',
      '{"2":"b","1":"a","cards":[true,false,null]}',
    ];
    const edits: ((root: Json) => void)[] = [
      (r) => (r['new'] = { x: [1, { y: 'z' }] }),
      (r) => (r['cards'] = [{ id: 'n' }, ...((r['cards'] as unknown[]) ?? [])]),
      (r) => (r['cards'] = []),
      (r) => (r['cards'] = [...((r['cards'] as unknown[]) ?? [])].reverse()),
      (r) => delete r['cards'],
    ];
    for (const text of samples)
      for (const edit of edits) {
        const expected = JSON.parse(text) as Json;
        edit(expected);
        expect(JSON.parse(change(text, edit)), text).toEqual(expected);
      }
  });

  test('the parsed value of __proto__ is data, not a prototype', () => {
    const text = '{"cards":[{"__proto__":{"a":1},"id":"1"}]}';
    expect(change(text, () => {})).toBe(text);
  });
});
