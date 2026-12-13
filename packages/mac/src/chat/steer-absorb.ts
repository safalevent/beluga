import { useLayoutEffect, useRef } from 'react';
import { reducedMotion } from '../lib/reduced-motion.js';
import s from './chat.module.css';

/**
 * The moment your agent reads a message you steered in (BLG-1262). While it waits, the message is
 * the chat's last row, below the working line. When it's read it moves up to where it was read
 * (live-tail.ts), and this makes that move a story you can follow: the bubble lifts off from the
 * bottom and glides up into its new place, its dashed outline turning solid on the way
 * (taken in). Once it lands, two checks draw in under it, and the agent's working line just
 * below it gets one soft sweep (it acts on it now). With reduced motion it just shows in place.
 */

/** How long the bubble glides up. */
export const ABSORB_MS = 620;
/** How long the checks and the working line's sweep play once it lands. */
const AFTER_MS = 1100;
/** Lifts a little, then settles with the slightest overshoot. */
const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)';

interface Seen {
  readonly top: number;
  readonly left: number;
  readonly scroll: number;
}

const scrollerOf = (row: HTMLElement): HTMLElement | null => row.closest<HTMLElement>('[data-chat-scroll]');

/** The working line the agent goes on with, below this row: the first one after it. */
function workingBelow(row: HTMLElement): HTMLElement | undefined {
  const holder = row.closest<HTMLElement>('[data-index]');
  const at = Number(holder?.dataset.index);
  if (!holder?.parentElement || Number.isNaN(at)) return undefined;
  const after = [...holder.parentElement.querySelectorAll<HTMLElement>('[data-index]')]
    .filter((el) => Number(el.dataset.index) > at)
    .sort((x, y) => Number(x.dataset.index) - Number(y.dataset.index));
  for (const el of after) {
    const line = el.querySelector<HTMLElement>('[data-working]');
    if (line) return line;
  }
  return undefined;
}

/** Marks an element for a moment (a CSS animation keyed on the attribute), then clears it. */
function flash(el: HTMLElement, attr: string, ms: number): void {
  el.setAttribute(attr, '');
  setTimeout(() => el.removeAttribute(attr), ms);
}

/** After it lands: the checks draw in, the working line below sweeps once. */
function settle(row: HTMLElement): void {
  flash(row, 'data-steer-absorbed', AFTER_MS);
  const line = workingBelow(row);
  if (line) flash(line, 'data-picked-up', AFTER_MS);
}

/**
 * The row itself glides (not a copy): it starts where it waited and eases into its new place,
 * following the list as it settles (the tail below it still growing). Its holder is lifted over
 * the rows it passes on the way up.
 */
function glide(row: HTMLElement, from: Seen): void {
  const scroller = scrollerOf(row);
  const moved = (scroller?.scrollTop ?? 0) - from.scroll;
  const to = row.getBoundingClientRect();
  row.style.visibility = '';
  const dy = from.top - moved - to.top;
  if (!to.width || !to.height || Math.abs(dy) < 4) return settle(row);
  const holder = row.closest<HTMLElement>('[data-index]');
  if (holder) holder.style.zIndex = '2';
  row.setAttribute('data-steer-absorbing', '');
  const bubble = row.querySelector<HTMLElement>(`.${s.bubble}`);
  // Its outline turns from dashed (waiting) to solid (taken in) on the way up.
  bubble?.classList.add(s.absorbBubble ?? 'absorbBubble');
  const anim = row.animate(
    [
      { transform: `translate(${from.left - to.left}px, ${dy}px) scale(1)` },
      { transform: `translate(${from.left - to.left}px, ${dy - 6}px) scale(1.02)`, offset: 0.14 },
      { transform: 'translate(0, 0) scale(1)' },
    ],
    { duration: ABSORB_MS, easing: GLIDE },
  );
  const done = (): void => {
    if (holder) holder.style.zIndex = '';
    row.removeAttribute('data-steer-absorbing');
    bubble?.classList.remove(s.absorbBubble ?? 'absorbBubble');
    settle(row);
  };
  anim.finished.then(done, done);
}

/**
 * On your steered message's row: notes where it sits while it waits, and plays the move when the
 * agent reads it (`pending` true, then `read` true). Only that moment animates: a message already
 * read (the chat opened later, a row scrolled back into view) just shows.
 */
export function useSteerAbsorb(ref: React.RefObject<HTMLElement | null>, pending: boolean, read: boolean): void {
  const seen = useRef<Seen | undefined>(undefined);
  const was = useRef(pending);
  useLayoutEffect(() => {
    const row = ref.current;
    const wasPending = was.current;
    was.current = pending;
    if (!row) return;
    if (pending) {
      // Where it sits, kept current while rows above it grow (the turn's steps) or the chat scrolls.
      const note = (): void => {
        const r = row.getBoundingClientRect();
        seen.current = { top: r.top, left: r.left, scroll: scrollerOf(row)?.scrollTop ?? 0 };
      };
      note();
      const list = row.closest<HTMLElement>('[data-index]')?.parentElement;
      const scroller = scrollerOf(row);
      const watch = typeof ResizeObserver === 'function' && list ? new ResizeObserver(note) : undefined;
      if (list) watch?.observe(list);
      scroller?.addEventListener('scroll', note, { passive: true });
      return () => {
        watch?.disconnect();
        scroller?.removeEventListener('scroll', note);
      };
    }
    const from = seen.current;
    seen.current = undefined;
    if (!wasPending || !read || !from) return;
    if (reducedMotion()) return settle(row);
    // Two frames out of sight: the virtualized list measures and places the row in its new spot.
    row.style.visibility = 'hidden';
    requestAnimationFrame(() => requestAnimationFrame(() => glide(row, from)));
  }, [ref, pending, read]);
}
