import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Dashboard, type Tile, layoutTiles, placeTile } from '@beluga/core/sentinel/dashboard-model.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { useApi } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';
import { INCOMING, openGallery, setIncoming, useIncoming } from './gallery.js';
import { GAP, bottomOf, emptyCells } from './grid.js';
import { TileCell, type TileSize } from './TileCell.js';
import { tileSource } from './tile-source.js';
import { useGlide } from './use-glide.js';
import { type Spot, useTileDrag } from './use-tile-drag.js';
import n from '../numbers.module.css';

const ADD = '\u0000add';

/**
 * The tiles, each at its own column and row. Pick one up anywhere on it and put it anywhere: a tile
 * in the way goes to the nearest free spot, the others stay put. Drag an edge or the corner for a
 * size. With `tiles`, only those are shown (one project's part of the board), in order and in place.
 */
export function BoardGrid({ d, state, tiles: only, projects = [], still }: { d: Dashboard; state: SentinelState; tiles?: readonly Tile[]; /** To look at: nothing moves, nothing is added. */ still?: boolean; projects?: ReadonlyArray<{ readonly id: string; readonly name: string }> }) {
  const api = useApi();
  const a = useSentinelActions();
  const grid = useRef<HTMLDivElement>(null);
  // Dropped: the board shows the new places at once, until the saved board comes back with them.
  const [moved, setMoved] = useState<{ readonly id: string; readonly to: Spot; readonly tiles: readonly Tile[] }>();
  // An edge being dragged (or just let go): that size, so the tiles around make room as it grows.
  const [sized, setSized] = useState<{ readonly id: string; readonly size: TileSize; readonly tiles: readonly Tile[] }>();

  // A widget on its way from the gallery (board/gallery.ts): its place shows until the board has it.
  const coming = useIncoming(d.id);
  const arrived = coming?.landing ? d.tiles.find((t) => !coming.landing!.before.has(t.id)) : undefined;
  const saved = only ?? (moved && moved.tiles === d.tiles ? placeTile(d.tiles, moved.id, moved.to.col, moved.to.row) : d.tiles);
  const tiles = sized && (only || sized.tiles === d.tiles) ? saved.map((t) => (t.id === sized.id ? { ...t, width: sized.size.w, height: sized.size.h } : t)) : saved;
  const settled = useRef({ tiles, places: layoutTiles(tiles, !!only) });
  settled.current = { tiles, places: layoutTiles(tiles, !!only) };

  const put = useCallback(
    (id: string, to: Spot): void => {
      setMoved({ id, to, tiles: d.tiles });
      void a.act(() => api.dashboard.moveTile(d.id, id, to));
    },
    [a, api, d.id, d.tiles],
  );
  const { lift, onPointerDown } = useTileDrag({
    grid,
    gap: GAP,
    ghostClass: n.ghost!,
    placeOf: (id) => settled.current.places.get(id),
    // Two rows below the last, to drop it in.
    maxRow: () => bottomOf(settled.current.places) + 1,
    onLift: () => glide.learn(),
    onDrop: (id, r, to) => {
      glide.from(id, r);
      if (to) put(id, to);
    },
  });

  const guest = !only && coming && !arrived && (coming.spot || coming.landing) ? coming : undefined;
  const withGuest = guest ? [...tiles, guest.tile] : tiles;
  const shown = lift ? placeTile(tiles, lift.id, lift.spot.col, lift.spot.row) : guest?.spot ? placeTile(withGuest, INCOMING, guest.spot.col, guest.spot.row) : withGuest;
  const places = layoutTiles(shown, !!only);
  const glide = useGlide(grid, `${shown.map((x) => { const p = places.get(x.id); return `${x.id}:${x.width}:${x.height ?? 1}:${p?.col}:${p?.row}`; }).join(' ')}|${lift?.id ?? ''}`);

  // It is here: it glides from where it was let go to its place, and the board follows it there.
  const flown = useRef<string>(undefined);
  if (arrived && flown.current !== arrived.id) {
    flown.current = arrived.id;
    glide.from(arrived.id, coming!.landing!.from);
  }
  useEffect(() => {
    if (!arrived) return;
    setIncoming(undefined);
    grid.current?.querySelector(`[data-tile="${CSS.escape(arrived.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [arrived?.id]);

  const onSize = useCallback((id: string, size: TileSize | undefined): void => setSized(size ? { id, size, tiles: d.tiles } : undefined), [d.tiles]);
  const onStep = useCallback(
    (id: string, dx: number, dy: number): void => {
      const p = settled.current.places.get(id);
      if (p) put(id, { col: p.col + dx, row: Math.max(0, p.row + dy) });
    },
    [put],
  );
  const sources = useMemo(() => new Map(d.tiles.map((t) => [t.id, tileSource(state, t, projects)])), [d.tiles, state.items, projects]);

  // Add sits where a new tile would go.
  const add = layoutTiles([...shown, { id: ADD, kind: 'number', width: 1 }], !!only).get(ADD);
  // The empty cells, never seen: they keep an empty row its height (two rows more below while a tile is in the air).
  const slots = only ? [] : emptyCells([...places.values(), ...(add && !lift && !guest && d.tiles.length ? [add] : [])], lift || guest ? bottomOf(settled.current.places) + 2 : bottomOf(places));
  // The tiles stay in the board's own order in the page, so none is made again when another is moved past it.
  const inOrder = only ?? (guest ? [...d.tiles, guest.tile] : d.tiles);
  const now = new Map(shown.map((t) => [t.id, t]));
  return (
    <div ref={grid} className={n.grid} data-grid="" role="list" aria-label={`${d.name}’s tiles`} {...(only || still ? {} : { onPointerDown })}>
      {inOrder.map((t) => {
        const p = places.get(t.id);
        return <TileCell key={t.id} d={d} tile={sized?.id === t.id ? now.get(t.id)! : t} state={state} source={sources.get(t.id)} movable={!only && !still} col={p && p.col + 1} row={p && p.row + 1} lifted={lift?.id === t.id || t.id === INCOMING} onSize={onSize} onStep={onStep} />;
      })}
      {slots.map((c) => (
        <div key={`${c.col}:${c.row}`} className={n.slot} style={{ '--col': c.col + 1, '--row': c.row + 1 } as React.CSSProperties} aria-hidden="true" />
      ))}
      {lift || guest || only || still ? null : (
        <button type="button" className={n.addCell} data-first={d.tiles.length ? undefined : ''} style={d.tiles.length && add ? ({ '--col': add.col + 1, '--row': add.row + 1 } as React.CSSProperties) : undefined} onClick={() => openGallery(d.id)} aria-label="Add a widget here">
          <Icon name="plus" size={14} />
          <span>{d.tiles.length ? 'Add' : 'Pick a widget from your whales'}</span>
        </button>
      )}
    </div>
  );
}
