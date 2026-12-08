/**
 * `list` with the entry at `from` moved to `to` (both indices into `list`). Out-of-range
 * or equal indices return an unchanged copy.
 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** A row being dragged up or down a list of equal rows. */
export interface RowDrag {
  from: number;
  /** Where it would land. */
  to: number;
  /** How far it has moved, held between the first and last rows. */
  dy: number;
  /** One row plus the gap below it. */
  pitch: number;
}

/**
 * Where row `i` draws during `drag`: the picked-up row follows the pointer, and the rows
 * between its old and new slots step aside to open the gap. The DOM keeps the saved order
 * until the drop, so the steps can animate.
 */
export function rowDragOffset({ from, to, dy, pitch }: RowDrag, i: number): number {
  if (i === from) return dy;
  if (from < to && i > from && i <= to) return -pitch;
  if (from > to && i >= to && i < from) return pitch;
  return 0;
}
