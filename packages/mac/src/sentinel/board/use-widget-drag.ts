import { useEffect, useRef } from 'react';
import { type GridBox, GRID_COLUMNS, type Tile, gridSpot } from '@beluga/core/sentinel/dashboard-model.js';
import { edgeSpeed, isDrag } from '../../tasks/board-drag.js';
import { INCOMING, incomingNow, setIncoming } from './gallery.js';
import { GAP } from './grid.js';
import type { Spot } from './use-tile-drag.js';
import { still } from './use-glide.js';

/**
 * A widget taken from the gallery onto the board (board/use-tile-drag.ts moves the ones already
 * there): a copy of its preview follows the pointer, grows to the size it has on the board, and the
 * board opens its place. Let go anywhere else, or press Escape, and it goes back. A plain click adds
 * it to the first free place.
 */
export interface WidgetDragHost {
  readonly dashboardId: string;
  readonly tile: () => Omit<Tile, 'id'>;
  /** Its real size in the preview, before it was scaled down. */
  readonly size: () => { readonly w: number; readonly h: number };
  readonly ghostClass: string;
  /** Into the board: at `spot`, or (a click) where there is room. */
  readonly add: (spot: Spot | undefined) => Promise<boolean>;
}

const gridOf = (dashboardId: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-dashboard="${CSS.escape(dashboardId)}"] [data-grid]`);
const scrollerOf = (el: HTMLElement): HTMLElement | undefined => {
  for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  return undefined;
};
const tilesIn = (grid: HTMLElement | null): ReadonlySet<string> => new Set([...(grid?.querySelectorAll<HTMLElement>(':scope > [data-tile]') ?? [])].map((x) => x.dataset.tile!));

export function useWidgetDrag(host: WidgetDragHost): (e: React.PointerEvent<HTMLElement>) => void {
  const now = useRef(host);
  now.current = host;
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stop.current?.(), []);

  const land = (from: DOMRect, spot: Spot | undefined): void => {
    const { dashboardId, tile, add } = now.current;
    const grid = gridOf(dashboardId);
    setIncoming({ dashboardId, tile: { ...tile(), id: INCOMING }, ...(spot ? { spot } : {}), landing: { from, before: tilesIn(grid) } });
    // Not added: its place closes again. (Added: the board clears this when the real one is there.)
    void add(spot).then((ok) => !ok && setIncoming(undefined));
  };

  return (e) => {
    if (e.button !== 0 || stop.current) return;
    const frame = e.currentTarget;
    const face = frame.querySelector<HTMLElement>('[data-widget-face]');
    if (!face) return;
    const down = { x: e.clientX, y: e.clientY };
    const { dashboardId, size, tile, ghostClass } = now.current;
    const real = size();
    const start = face.getBoundingClientRect();
    const small = start.width / real.w;
    const grid = gridOf(dashboardId);
    const box = grid?.getBoundingClientRect();
    // On a board too narrow for six columns the tiles only flow: dropped on it, it goes where there is room.
    const places = Boolean(box && box.width > 680);
    const cols = Math.min(tile().width, GRID_COLUMNS);
    const wide = box ? (cols * (box.width + GAP)) / GRID_COLUMNS - GAP : real.w;
    const big = Math.min(1.15, wide / real.w);
    // Where in it the hand is, as a part of its size: it stays there while it grows.
    const at0 = { x: (down.x - start.left) / start.width, y: (down.y - start.top) / start.height };
    let ghost: HTMLElement | undefined;
    let at = { ...down };
    let scale = small;
    let raf = 0;
    let spot: Spot | undefined;
    let over = false;

    const draw = (): void => {
      raf = 0;
      if (!ghost) return;
      over = Boolean(grid && box && insideBoard(grid, at));
      const want = over ? big : Math.max(small, Math.min(big, small * 1.12));
      scale += (want - scale) * (still() ? 1 : 0.22);
      const left = at.x - at0.x * real.w * scale;
      const top = at.y - at0.y * real.h * scale;
      ghost.style.transform = `translate3d(${left}px, ${top}px, 0) scale(${scale})`;
      const scroller = grid && scrollerOf(grid);
      const edge = over && scroller ? scroller.getBoundingClientRect() : undefined;
      const scroll = edge ? edgeSpeed(at.y, edge.top, edge.bottom) : 0;
      if (scroll) scroller!.scrollTop += scroll;
      const next = over && places ? spotAt(grid!, left, top, cols) : undefined;
      if (next?.col !== spot?.col || next?.row !== spot?.row) {
        spot = next;
        setIncoming({ dashboardId, tile: { ...tile(), id: INCOMING }, ...(spot ? { spot } : {}) });
      }
      if (scroll || Math.abs(want - scale) > 0.004) raf = requestAnimationFrame(draw);
    };
    const pickUp = (): void => {
      ghost = face.cloneNode(true) as HTMLElement;
      ghost.setAttribute('aria-hidden', 'true');
      ghost.removeAttribute('data-widget-face');
      ghost.classList.add(ghostClass);
      Object.assign(ghost.style, { width: `${real.w}px`, height: `${real.h}px`, transformOrigin: '0 0' });
      document.body.append(ghost);
      frame.dataset.taken = '';
      document.documentElement.dataset.dragging = 'tile';
    };
    const move = (ev: PointerEvent): void => {
      at = { x: ev.clientX, y: ev.clientY };
      if (!ghost && isDrag(at.x - down.x, at.y - down.y)) pickUp();
      if (ghost && !raf) raf = requestAnimationFrame(draw);
    };
    const end = (keep: boolean): void => {
      stop.current?.();
      delete frame.dataset.taken;
      // A click: added where there is room, flying there from its preview.
      if (!ghost) return void (keep && land(start, undefined));
      const r = ghost.getBoundingClientRect();
      if (keep && (spot || (over && !places))) {
        ghost.remove();
        return land(r, spot);
      }
      if (incomingNow()) setIncoming(undefined);
      const back = ghost;
      const home = face.getBoundingClientRect();
      const done = (): void => back.remove();
      if (still()) return done();
      back.animate([{ transform: back.style.transform }, { transform: `translate3d(${home.left}px, ${home.top}px, 0) scale(${small})` }], { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }).finished.then(done, done);
    };
    const up = (): void => end(true);
    const lost = (): void => end(false);
    const key = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || !ghost) return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', lost);
    window.addEventListener('blur', lost);
    window.addEventListener('keydown', key, true);
    stop.current = () => {
      stop.current = undefined;
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', lost);
      window.removeEventListener('blur', lost);
      window.removeEventListener('keydown', key, true);
      delete document.documentElement.dataset.dragging;
    };
  };
}

/** Over the board's part of the page (its grid's width, and as low as the page goes). */
function insideBoard(grid: HTMLElement, at: { readonly x: number; readonly y: number }): boolean {
  const g = grid.getBoundingClientRect();
  const page = scrollerOf(grid)?.getBoundingClientRect() ?? g;
  return at.x >= g.left - 24 && at.x <= g.right + 12 && at.y >= Math.max(page.top, g.top - 40) && at.y <= page.bottom;
}

function spotAt(grid: HTMLElement, left: number, top: number, w: number): Spot {
  const r = grid.getBoundingClientRect();
  const rows = getComputedStyle(grid).gridTemplateRows.split(' ').map(parseFloat).filter(Number.isFinite);
  const box: GridBox = { left: r.left, top: r.top, width: r.width, gap: GAP, rows };
  return gridSpot(left, top, box, w, rows.length + 1);
}
