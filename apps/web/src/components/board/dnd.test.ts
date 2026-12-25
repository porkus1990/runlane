/** Where a dragged card lands, by pointer and by keyboard. Rectangles stand for the board. */
import { describe, expect, test } from 'vitest';
import { collision, keyboardCoordinates } from './dnd.ts';

interface Item {
  id: string;
  type: 'column' | 'card';
  left: number;
  top: number;
  width?: number;
  height?: number;
  /** Column a card lies in. */
  column?: string;
}

const rect = ({ left, top, width = 100, height = 40 }: Item) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

const container = (item: Item) => ({
  id: item.id,
  data: { current: { type: item.type } },
  node: { current: { closest: () => ({ dataset: { columnId: item.column } }) } },
  rect: { current: rect(item) },
});

const column = (id: string, left: number): Item => ({
  id,
  type: 'column',
  left,
  top: 0,
  height: 600,
});
const card = (id: string, col: Item, top: number): Item => ({
  id,
  type: 'card',
  left: col.left,
  top,
  column: col.id,
});

const a = column('a', 0);
const b = column('b', 200);
const empty = column('e', 400);
const a1 = card('a1', a, 50);
const a2 = card('a2', a, 100);
const b1 = card('b1', b, 50);
const b2 = card('b2', b, 200);
const board = [a, b, empty, a1, a2, b1, b2];

function collide(
  pointer: { x: number; y: number } | null,
  { type = 'card', at = { left: 0, top: 0 } } = {},
  items: Item[] = board,
) {
  return collision({
    active: { id: 'x', data: { current: { type } }, rect: { current: {} } },
    collisionRect: rect({ id: 'x', type: 'card', ...at }),
    droppableContainers: items.map(container),
    droppableRects: new Map(items.map((i) => [i.id, rect(i)])),
    pointerCoordinates: pointer,
  } as never).map((c) => c.id);
}

describe('collision', () => {
  test('a dragged column only meets columns', () => {
    const ids = collide({ x: 210, y: 60 }, { type: 'column', at: { left: 190, top: 0 } });
    expect(ids[0]).toBe('b');
    expect(ids).not.toContain('b1');
  });

  test('the card under the pointer wins over its column', () => {
    expect(collide({ x: 50, y: 110 })).toEqual(['a2']);
  });

  test('between cards the nearest card of that column is taken', () => {
    expect(collide({ x: 250, y: 500 }, { at: { left: 200, top: 190 } })[0]).toBe('b2');
  });

  test('an empty column takes the card itself', () => {
    expect(collide({ x: 450, y: 300 })).toEqual(['e']);
  });

  test('beside all columns the closest target counts', () => {
    expect(collide({ x: 900, y: 60 }, { at: { left: 800, top: 50 } })[0]).toBeDefined();
  });

  test('without a pointer the middle of the dragged card decides', () => {
    expect(collide(null, { at: { left: 400, top: 200 } })).toEqual(['e']);
    expect(collide(null, { at: { left: 0, top: 99 } })).toEqual(['a2']);
  });
});

function press(
  code: string,
  {
    active = 'a1',
    type = 'card',
    at = a1 as Item,
    over,
    items = board,
  }: { active?: string; type?: string; at?: Item; over?: string; items?: Item[] } = {},
) {
  let prevented = false;
  const containers = items.map(container);
  const result = keyboardCoordinates(
    { code, preventDefault: () => (prevented = true) } as never,
    {
      context: {
        active: { id: active, data: { current: { type } } },
        collisionRect: rect(at),
        droppableContainers: { getEnabled: () => containers },
        droppableRects: new Map(items.map((i) => [i.id, rect(i)])),
        over: over ? { id: over } : null,
      },
    } as never,
  );
  return { result, prevented };
}

describe('keyboard', () => {
  test('other keys are left to the browser', () => {
    expect(press('Enter')).toEqual({ result: undefined, prevented: false });
  });

  test('down and up go to the neighbouring card', () => {
    expect(press('ArrowDown').result).toEqual({ x: 0, y: 100 });
    expect(press('ArrowUp', { active: 'a2', at: a2 }).result).toEqual({ x: 0, y: 50 });
    // The card the dragged one is over counts, not the dragged one.
    expect(press('ArrowUp', { over: 'a2' }).result).toEqual({ x: 0, y: 50 });
  });

  test('at the end of a column nothing moves', () => {
    expect(press('ArrowUp')).toEqual({ result: undefined, prevented: true });
    expect(press('ArrowDown', { active: 'a2', at: a2 }).result).toBeUndefined();
  });

  test('right goes to the card at about the same height of the next column', () => {
    expect(press('ArrowRight', { at: a2 }).result).toEqual({ x: 200, y: 50 });
    expect(press('ArrowRight', { at: { ...a2, top: 260 } }).result).toEqual({ x: 200, y: 200 });
    // Above every card: the first one.
    expect(press('ArrowRight', { at: { ...a1, top: 0 } }).result).toEqual({ x: 200, y: 50 });
  });

  test('an empty column is entered just below its head', () => {
    expect(press('ArrowRight', { at: b1, active: 'b1' }).result).toEqual({ x: 408, y: 52 });
  });

  test('left of the first and right of the last column there is nothing', () => {
    expect(press('ArrowLeft').result).toBeUndefined();
    expect(press('ArrowRight', { at: { ...a1, left: 400 } }).result).toBeUndefined();
  });

  test('a column moves sideways only, from column to column', () => {
    const options = { active: 'a', type: 'column', at: a };
    expect(press('ArrowRight', options).result).toEqual({ x: 200, y: 0 });
    expect(press('ArrowDown', options).result).toBeUndefined();
  });

  test('a card outside every column does not move', () => {
    expect(press('ArrowDown', { at: { ...a1, left: 900 } }).result).toBeUndefined();
  });
});
