import { powerSaving } from '../../lib/power.js';
import { onWindowActive, windowActive } from '../../lib/window-active.js';

/**
 * The small things an idle character does: a blink, a flick of the tail, a look around. One clock
 * for all of them: every couple of seconds one animal on screen gets a short turn (a class for half
 * a second), and nothing moves between turns, so a page of thirty costs what one does. No clock at
 * all while no character is shown, while you look at another window, or with reduced motion.
 */

const TURNS = ['blink', 'blink', 'blink', 'flick', 'peek'] as const;
type Turn = (typeof TURNS)[number];
const LASTS: Readonly<Record<Turn, number>> = { blink: 260, flick: 900, peek: 1_600 };
const SOONEST_MS = 900;
const SPREAD_MS = 1_700;

const animals = new Set<Element>();
const onScreen = new Set<Element>();
let timer: ReturnType<typeof setTimeout> | undefined;
let watching: (() => void) | undefined;
let seen: IntersectionObserver | undefined;

const still = (): boolean => document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches || powerSaving();
const pick = <T,>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)]!;

function give(el: Element, turn: Turn): void {
  el.setAttribute('data-turn', turn);
  setTimeout(() => el.getAttribute('data-turn') === turn && el.removeAttribute('data-turn'), LASTS[turn]);
}

function next(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!onScreen.size || !windowActive()) return;
  timer = setTimeout(() => {
    if (!still()) give(pick([...onScreen]), pick(TURNS));
    next();
  }, SOONEST_MS + Math.random() * SPREAD_MS);
}

/** This one is alive while it is mounted. → stop. */
export function lifeOf(el: Element): () => void {
  if (!animals.size) {
    seen = new IntersectionObserver((entries) => {
      for (const e of entries) (e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target));
      if (!timer || !onScreen.size) next();
    });
    watching = onWindowActive(next);
  }
  animals.add(el);
  seen?.observe(el);
  return () => {
    animals.delete(el);
    onScreen.delete(el);
    seen?.unobserve(el);
    if (animals.size) return;
    seen?.disconnect();
    watching?.();
    clearTimeout(timer);
    timer = seen = watching = undefined;
  };
}
