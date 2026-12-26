import { GRID_COLUMNS, type TilePlace } from '@beluga/core/sentinel/dashboard-model.js';

/** The grid's gap (numbers.module.css .grid), for working out a column's width. */
export const GAP = 12;

/** A row's height (numbers.module.css .cell): a chart, a number and a whale with room to breathe. */
export const ROW = 150;

/** The row just under the board's last tile. */
export const bottomOf = (places: ReadonlyMap<string, TilePlace>): number => Math.max(0, ...[...places.values()].map((p) => p.row + p.h));

/** The cells of rows 0 to `rows` (not included) no tile covers. */
export function emptyCells(taken: readonly TilePlace[], rows: number): Array<{ readonly col: number; readonly row: number }> {
  const covered = new Set(taken.flatMap((p) => Array.from({ length: p.w * p.h }, (_, i) => `${p.col + (i % p.w)}:${p.row + Math.floor(i / p.w)}`)));
  const out: Array<{ col: number; row: number }> = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < GRID_COLUMNS; col++) if (!covered.has(`${col}:${row}`)) out.push({ col, row });
  return out;
}
