/**
 * Collision detection and keyboard movement of the board. Both think in columns first and in cards
 * second; the generic helpers of dnd-kit lose their way between lists of different heights.
 */
import {
  closestCenter,
  closestCorners,
  KeyboardCode,
  pointerWithin,
  type CollisionDetection,
  type DroppableContainer,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core';

const isType = (type: string) => (c: DroppableContainer) => c.data.current?.['type'] === type;

const columnIdOf = (c: DroppableContainer) =>
  c.node.current?.closest<HTMLElement>('[data-column-id]')?.dataset['columnId'];

export const collision: CollisionDetection = (args) => {
  const columns = args.droppableContainers.filter(isType('column'));
  if (args.active.data.current?.['type'] === 'column') {
    return closestCenter({ ...args, droppableContainers: columns });
  }
  // With the keyboard there is no pointer: the middle of the dragged card stands for it.
  const point = args.pointerCoordinates ?? {
    x: args.collisionRect.left + args.collisionRect.width / 2,
    y: args.collisionRect.top + 1,
  };
  const hits = pointerWithin({ ...args, pointerCoordinates: point });
  const card = hits.find((h) =>
    args.droppableContainers.some((c) => c.id === h.id && isType('card')(c)),
  );
  if (card) return [card];
  const column = columns.find((c) => {
    const rect = args.droppableRects.get(c.id);
    return rect && rect.left <= point.x && point.x <= rect.right;
  });
  if (!column) return closestCorners(args);
  const inColumn = args.droppableContainers.filter(
    (c) => isType('card')(c) && columnIdOf(c) === column.id,
  );
  return inColumn.length > 0
    ? closestCorners({ ...args, droppableContainers: inColumn })
    : [{ id: column.id }];
};

/** Left/right jump to the neighbouring column, up/down to the neighbouring card. */
export const keyboardCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  const { active, collisionRect, droppableContainers, droppableRects, over } = context;
  const horizontal = event.code === KeyboardCode.Left || event.code === KeyboardCode.Right;
  const vertical = event.code === KeyboardCode.Up || event.code === KeyboardCode.Down;
  if (!active || !collisionRect || (!horizontal && !vertical)) return undefined;
  event.preventDefault();

  const step = event.code === KeyboardCode.Left || event.code === KeyboardCode.Up ? -1 : 1;
  const all = droppableContainers.getEnabled();
  const rectOf = (c: DroppableContainer) => droppableRects.get(c.id);
  const columns = all
    .filter((c) => isType('column')(c) && rectOf(c))
    .sort((a, b) => rectOf(a)!.left - rectOf(b)!.left);
  const cardsOf = (columnId: unknown) =>
    all
      .filter((c) => isType('card')(c) && rectOf(c) && columnIdOf(c) === columnId)
      .sort((a, b) => rectOf(a)!.top - rectOf(b)!.top);

  const x = collisionRect.left + collisionRect.width / 2;
  const current = columns.findIndex((c) => rectOf(c)!.left <= x && x <= rectOf(c)!.right);
  if (current < 0) return undefined;
  const isColumn = active.data.current?.['type'] === 'column';

  let target: DroppableContainer | undefined;
  if (horizontal) {
    const column = columns[current + step];
    if (!column) return undefined;
    const cards = isColumn ? [] : cardsOf(column.id);
    // The card at about the same height, else the column itself.
    target = cards.findLast((c) => rectOf(c)!.top <= collisionRect.top + 1) ?? cards[0] ?? column;
    if (target === column && !isColumn) {
      const rect = rectOf(column)!;
      return { x: rect.left + 8, y: rect.top + 52 };
    }
  } else {
    if (isColumn) return undefined;
    const cards = cardsOf(columns[current]!.id);
    const index = cards.findIndex((c) => c.id === (over?.id ?? active.id));
    target = cards[index + step];
    if (!target) return undefined;
  }
  const rect = rectOf(target)!;
  return { x: rect.left, y: rect.top };
};
