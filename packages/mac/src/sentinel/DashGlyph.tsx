import { type Dashboard, layoutTiles } from '@beluga/core/sentinel/dashboard-model.js';

/** Whole pixels, so it's sharp: a column is 2 and a gap of 1, a row 3 and a gap of 1. */
const COL = 3;
const ROW = 4;
const ROWS = 3;
const W = 6 * COL - 1;
const H = ROWS * ROW - 1;

/** A dashboard's own icon: its tiles as they lie, small (each one looks like itself, not like every other). */
export function DashGlyph({ d }: { d: Pick<Dashboard, 'tiles'> }) {
  const places = layoutTiles(d.tiles.filter((t) => t.kind !== 'divider').map(({ col: _c, row: _r, ...t }) => t));
  const boxes = [...places.values()].filter((p) => p.row < ROWS);
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} fill="currentColor" aria-hidden="true">
      {boxes.length ? (
        boxes.map((p) => (
          <rect key={`${p.col}:${p.row}`} x={p.col * COL} y={p.row * ROW} width={p.w * COL - 1} height={Math.min(p.h, ROWS - p.row) * ROW - 1} rx={0.5} opacity={p.w > 1 ? 0.45 : 0.9} />
        ))
      ) : (
        <rect x={0.5} y={0.5} width={W - 1} height={H - 1} rx={2} fill="none" stroke="currentColor" opacity={0.6} />
      )}
    </svg>
  );
}
