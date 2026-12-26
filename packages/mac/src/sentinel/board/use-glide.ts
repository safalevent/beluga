import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Tiles move like widgets on a phone: when a place or a size changes (a tile lifted, the spot under
 * it moving, a drop), each starts where and as big as it was and glides to its new place (FLIP),
 * instead of jumping. One caught in the middle of a glide goes on from where it is. Still with
 * reduced motion.
 */
export interface Place {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const still = (): boolean => document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const GLIDE = 'glide';
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const isGlide = (a: Animation): boolean => a.id === GLIDE;

/** `order`: changes whenever a tile's place or size does. */
export function useGlide(grid: React.RefObject<HTMLDivElement | null>, order: string) {
  const was = useRef(new Map<string, Place>());
  /** Tiles that come from the pointer, not from the grid (a drop): they fly in above the others. */
  const flying = useRef(new Set<string>());
  const cells = (): HTMLElement[] => [...(grid.current?.querySelectorAll<HTMLElement>(':scope > [data-tile]') ?? [])];
  // In the grid, not the window: scrolling moves nothing.
  const placeOf = (el: HTMLElement, box: DOMRect): Place => {
    const r = el.getBoundingClientRect();
    return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
  };
  const measure = (els: readonly HTMLElement[]): Map<string, Place> => {
    const box = grid.current?.getBoundingClientRect() ?? new DOMRect();
    return new Map(els.map((el) => [el.dataset.tile!, placeOf(el, box)]));
  };
  const glide = (): void => {
    const els = cells();
    // Where the ones on their way are now, against where they are laid out: that much is still to go.
    const moving = els.filter((el) => el.getAnimations().some(isGlide));
    const seen = measure(moving);
    for (const el of moving) for (const a of el.getAnimations()) if (isGlide(a)) a.cancel();
    const at = measure(els);
    if (!still()) {
      for (const el of els) {
        const id = el.dataset.tile!;
        const old = was.current.get(id);
        const to = at.get(id)!;
        if (!old) continue;
        const on = seen.get(id);
        const dx = old.x - to.x + (on ? on.x - to.x : 0);
        const dy = old.y - to.y + (on ? on.y - to.y : 0);
        const sized = Math.abs(old.w - to.w) >= 1 || Math.abs(old.h - to.h) >= 1;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && !sized) continue;
        const above = flying.current.has(id) ? { zIndex: 4 } : {};
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px)`, ...(sized ? { width: `${old.w}px`, height: `${old.h}px` } : {}), ...above },
            { transform: 'none', ...(sized ? { width: `${to.w}px`, height: `${to.h}px` } : {}), ...above },
          ],
          { id: GLIDE, duration: 300, easing: EASE },
        );
      }
    }
    flying.current.clear();
    was.current = at;
  };
  useLayoutEffect(glide, [order]);
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    // The window or the panel beside it changed the board's width: just learn the new places.
    const room = new ResizeObserver(() => {
      if (!cells().some((c) => c.getAnimations().some(isGlide))) was.current = measure(cells());
    });
    room.observe(el);
    return () => room.disconnect();
  }, []);
  return {
    /** Learn every place again, just before a tile is lifted (a chart may have grown since). */
    learn: (): void => void (was.current = measure(cells())),
    /** A tile let go in the air: it glides home from there. */
    from: (id: string, r: DOMRect): void => {
      const box = grid.current?.getBoundingClientRect() ?? new DOMRect();
      was.current.set(id, { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
      flying.current.add(id);
    },
  };
}
