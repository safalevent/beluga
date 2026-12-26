import { useEffect, useRef, useState } from 'react';
import { type GridBox, gridSpot } from '@beluga/core/sentinel/dashboard-model.js';
import { edgeSpeed, isDrag, leanFor } from '../../tasks/board-drag.js';
import { still } from './use-glide.js';

/**
 * A tile picked up from anywhere on it. What follows the pointer is a copy of its element, moved by
 * the browser alone, once a frame; React hears only when the spot under it changes. The tile itself
 * stays mounted and holds the spot, so a chart in it is never drawn again. Near the top or bottom
 * edge the board scrolls. Escape puts it back.
 */
export type Spot = { readonly col: number; readonly row: number };
export interface Lift {
  readonly id: string;
  readonly spot: Spot;
}
interface Held {
  readonly id: string;
  readonly from: Spot;
  readonly span: number;
  readonly maxRow: number;
  /** Where in the tile it was taken. */
  readonly dx: number;
  readonly dy: number;
  /** The rows as they were when it was lifted: they stay put under the pointer while the others make room. */
  readonly rows: readonly number[];
  readonly ghost: HTMLElement;
  readonly scroller: HTMLElement | undefined;
  spot: Spot;
}

export interface DragHost {
  readonly grid: React.RefObject<HTMLDivElement | null>;
  readonly gap: number;
  readonly ghostClass: string;
  /** A tile's place now, and how low one can go. */
  readonly placeOf: (id: string) => { readonly col: number; readonly row: number; readonly w: number } | undefined;
  readonly maxRow: () => number;
  readonly onLift: () => void;
  /** Let go at `r`, over `to` (none: put back). */
  readonly onDrop: (id: string, r: DOMRect, to: Spot | undefined) => void;
}

/** What is pressed, not picked up: a button (but the face in its corner: that is where a hand lands), a field, a link, a menu, the handles. */
const PRESSED = 'button:not([data-grab]), input, textarea, a, [role="menu"], [data-resize]';

const scrollerOf = (el: HTMLElement): HTMLElement | undefined => {
  for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
  return undefined;
};

export function useTileDrag(host: DragHost): { readonly lift: Lift | undefined; readonly onPointerDown: (e: React.PointerEvent<HTMLElement>) => void } {
  const [lift, setLift] = useState<Lift>();
  const now = useRef(host);
  now.current = host;
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>): void => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-tile][data-movable]');
    if (e.button !== 0 || !cell || stop.current || (e.target as HTMLElement).closest(PRESSED)) return;
    const down = { x: e.clientX, y: e.clientY };
    let held: Held | undefined;
    let at = { ...down };
    let last = { x: down.x, t: performance.now() };
    let lean = 0;
    let frame = 0;

    const draw = (): void => {
      frame = 0;
      const grid = now.current.grid.current;
      if (!held || !grid) return;
      const t = performance.now();
      const speed = ((at.x - last.x) / Math.max(1, t - last.t)) * 1000;
      last = { x: at.x, t };
      // It sways a little with the hand, and comes to rest.
      lean += ((still() ? 0 : leanFor(speed, 2.5)) - lean) * 0.18;
      const left = at.x - held.dx;
      const top = at.y - held.dy;
      held.ghost.style.transform = `translate3d(${left}px, ${top}px, 0) rotate(${lean.toFixed(2)}deg) scale(1.03)`;
      const edge = held.scroller?.getBoundingClientRect();
      const scroll = edge ? edgeSpeed(at.y, edge.top, edge.bottom) : 0;
      if (scroll) held.scroller!.scrollTop += scroll;
      const r = grid.getBoundingClientRect();
      const box: GridBox = { left: r.left, top: r.top, width: r.width, gap: now.current.gap, rows: held.rows };
      const spot = gridSpot(left, top, box, held.span, held.maxRow);
      if (spot.col !== held.spot.col || spot.row !== held.spot.row) {
        held.spot = spot;
        setLift({ id: held.id, spot });
      }
      if (scroll || Math.abs(lean) > 0.05) frame = requestAnimationFrame(draw);
    };
    const pickUp = (): void => {
      const { grid, placeOf, maxRow, onLift, ghostClass } = now.current;
      const id = cell.dataset.tile!;
      const place = placeOf(id);
      if (!grid.current || !place) return;
      onLift();
      const r = cell.getBoundingClientRect();
      const ghost = cell.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-tile');
      ghost.removeAttribute('tabindex');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.add(ghostClass);
      Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px`, transform: `translate3d(${r.left}px, ${r.top}px, 0)` });
      document.body.append(ghost);
      const rows = getComputedStyle(grid.current).gridTemplateRows.split(' ').map(parseFloat).filter(Number.isFinite);
      const from = { col: place.col, row: place.row };
      held = { id, from, spot: from, span: place.w, maxRow: maxRow(), dx: down.x - r.left, dy: down.y - r.top, rows, ghost, scroller: scrollerOf(grid.current) };
      document.documentElement.dataset.dragging = 'tile';
      setLift({ id, spot: from });
    };
    const move = (ev: PointerEvent): void => {
      at = { x: ev.clientX, y: ev.clientY };
      if (!held && isDrag(at.x - down.x, at.y - down.y)) pickUp();
      if (held && !frame) frame = requestAnimationFrame(draw);
    };
    const end = (keep: boolean): void => {
      stop.current?.();
      if (!held) return;
      const { id, from, spot, ghost } = held;
      const r = ghost.getBoundingClientRect();
      ghost.remove();
      setLift(undefined);
      now.current.onDrop(id, r, keep && (spot.col !== from.col || spot.row !== from.row) ? spot : undefined);
      // The click that ends a drag opens nothing under it.
      const swallow = (ev: MouseEvent): void => (ev.stopPropagation(), ev.preventDefault());
      window.addEventListener('click', swallow, true);
      setTimeout(() => window.removeEventListener('click', swallow, true), 50);
    };
    const up = (): void => end(true);
    const lost = (): void => end(false);
    const key = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || !held) return;
      ev.preventDefault();
      end(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', lost);
    window.addEventListener('blur', lost);
    window.addEventListener('keydown', key);
    stop.current = () => {
      stop.current = undefined;
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', lost);
      window.removeEventListener('blur', lost);
      window.removeEventListener('keydown', key);
      delete document.documentElement.dataset.dragging;
    };
  };
  return { lift, onPointerDown };
}
