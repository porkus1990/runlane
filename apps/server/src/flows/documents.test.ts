import { expect, test } from 'vitest';
import { documentTab, notionBlocks } from './sources.ts';
const tab = (tabId: string, content: string) => ({
  tabId,
  title: tabId,
  documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content } }] } }] } },
});
test('Google Docs reads one selected tab even after parent tabs move', () => {
  const header = tab('header', 'unapproved');
  const second = { ...tab('body', 'other'), childTabs: [tab('t.3', 'allowed')] };
  const item = { documentId: 'file', tabs: [header, second] };
  expect(documentTab(item, 'file', 't.3')).toEqual({
    selectedTab: 't.3',
    body: 'allowed',
    tabs: [
      { id: 'header', title: 'header' },
      { id: 'body', title: 'body' },
      { id: 't.3', title: 't.3' },
    ],
  });
  expect(documentTab({ ...item, tabs: [second, header] }, 'file', 't.3').body).toBe('allowed');
  expect(() => documentTab({ ...item, tabs: [header] }, 'file', 't.3')).toThrow();
  expect(() => documentTab(item, 'wrong')).toThrow();
});
const block = (id: string) => ({
  type: 'paragraph',
  id,
  has_children: true,
  paragraph: { rich_text: [{ plain_text: id }] },
});
test('Notion follows block pages in order but does not expand linked pages', async () => {
  const seen: string[] = [];
  const result = await notionBlocks(async (path) => {
    seen.push(path);
    if (path.includes('/child/'))
      return {
        results: [
          {
            type: 'table_row',
            table_row: { cells: [[{ plain_text: 'row' }], [{ plain_text: 'data' }]] },
          },
        ],
        has_more: false,
        next_cursor: null,
      };
    if (path.includes('start_cursor'))
      return {
        results: [{ ...block('end'), has_children: false }],
        has_more: false,
        next_cursor: null,
      };
    return {
      results: [block('child'), { type: 'child_page', id: 'foreign', has_children: true }],
      has_more: true,
      next_cursor: 'after',
    };
  }, 'root');
  expect(seen).toHaveLength(3);
  expect(result).toBe('child\nrow\tdata\n[… child_page …]\nend');
});
test('Notion rejects missing pages, repeated cursors, cycles, denied blocks and excessive depth', async () => {
  const page = (results: unknown[], next_cursor: string | null = null, has_more = false) => ({
    results,
    next_cursor,
    has_more,
  });
  for (const cursor of ['same', null])
    await expect(notionBlocks(async () => page([], cursor, true), 'root')).rejects.toThrow();
  await expect(notionBlocks(async () => page([block('root')]), 'root')).rejects.toThrow();
  await expect(
    notionBlocks(async (path) => {
      if (path.includes('denied')) throw new Error('denied');
      return page([block('denied')]);
    }, 'root'),
  ).rejects.toThrow('denied');
  let count = 0;
  await expect(
    notionBlocks(async () => page([block('child' + ++count)]), 'root'),
  ).rejects.toThrow();
  expect(count).toBe(9);
});
