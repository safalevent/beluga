import { type RefObject, useContext, useLayoutEffect } from 'react';
import { type Corner, FrameContext } from '../layout/frame.js';

/** The room between a column and the card under it, on top of the card's own margin. */
const GAP = 6;

/** How much shorter a column is so it ends above the card in the window's corner: 0 when it isn't over it. */
export function liftOver(column: { readonly left: number; readonly right: number; readonly bottom: number }, corner: Corner, windowHeight: number): number {
  if (column.left >= corner.width || column.right <= 0) return 0;
  return Math.max(0, Math.ceil(column.bottom - (windowHeight - corner.height) + GAP));
}

/**
 * In Work the board has the whole window but for the sidebar's bottom card (layout/Workbench.tsx): the
 * columns over the card end above it, the rest reach the bottom. Followed as the board scrolls sideways.
 */
export function useColumnsAroundCorner(board: RefObject<HTMLElement | null>, scrollerOf: (board: HTMLElement) => HTMLElement): void {
  const { corner } = useContext(FrameContext);
  // After every draw: a column can come, go or fold open with any of them.
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    const fit = (): void => {
      const bottom = el.getBoundingClientRect().bottom - (Number.parseFloat(getComputedStyle(el).paddingBottom) || 0);
      const columns = [...el.querySelectorAll<HTMLElement>('[data-column]')];
      // Read all, then write: one layout for the lot.
      const lifts = columns.map((c) => (corner ? liftOver({ left: c.getBoundingClientRect().left, right: c.getBoundingClientRect().right, bottom }, corner, window.innerHeight) : 0));
      columns.forEach((c, i) => c.style.setProperty('--lift', `${lifts[i]}px`));
    };
    fit();
    if (!corner) return;
    const scroller = scrollerOf(el);
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    scroller.addEventListener('scroll', fit, { passive: true });
    return () => {
      watch.disconnect();
      scroller.removeEventListener('scroll', fit);
    };
  });
}
