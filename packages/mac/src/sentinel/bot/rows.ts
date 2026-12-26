import { useLayoutEffect, useState } from 'react';

/** Cards in full rows: no gap at the end of the last one. Pure, but for the width it reads. */

/** How many go in each row, at most `most`: as even as they can be, the shorter (so wider) rows first. 7 at 4 a row: 3 and 4. */
export function rowsOf(n: number, most: number): number[] {
  if (n <= 0) return [];
  const rows = Math.ceil(n / Math.max(1, most));
  const each = Math.floor(n / rows);
  const more = n % rows;
  return Array.from({ length: rows }, (_, i) => each + (i >= rows - more ? 1 : 0));
}

/** For each card, how many share its row. */
export const sharesOf = (n: number, most: number): number[] => rowsOf(n, most).flatMap((k) => Array<number>(k).fill(k));

/** As many as fit, each at least `min` wide with `gap` between. */
export const fitting = (width: number, min: number, gap: number): number => Math.max(1, Math.floor((width + gap) / (min + gap)));

/** An element's own width, as it changes (0 until it is on the page). */
export function useWidth(): readonly [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setWidth(el.clientWidth);
    const seen = new ResizeObserver(() => setWidth(el.clientWidth));
    seen.observe(el);
    return () => seen.disconnect();
  }, [el]);
  return [setEl, width];
}
