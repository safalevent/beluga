import { type RefObject, useLayoutEffect, useRef } from 'react';

/**
 * A button that becomes another one in place (BLG-1260: pinning a new main step). In one motion:
 * the width eases to the new one, the old icon and words lift away, the new icon pops in with a
 * small turn and the new words rise into place, with a touch of blur so they cross instead of jumping. The colour follows by
 * CSS (a transition on the button's background, the same length).
 *
 * Web Animations only: nothing re-renders while it runs. A change while one runs starts from
 * where that one is, never from a stale width. Only a change in place moves: `scope` (the
 * worktree) changing just shows the new button. With Reduce Motion, it just changes.
 */

export const MORPH_MS = 220;
/** Ease-out-quint: quick to leave, long and soft to settle. */
const SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const LEAVE_MS = 90;
/** A little overshoot, for the icon's pop. */
const POP = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

interface Running {
  readonly width: Animation;
  readonly ghost: HTMLElement;
}

const reduced = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** What the button shows (its icon and words), as a still copy laid over it while it leaves. */
function ghostOf(content: readonly Node[], el: HTMLElement): HTMLElement {
  const ghost = document.createElement('span');
  const style = getComputedStyle(el);
  Object.assign(ghost.style, {
    position: 'absolute',
    inset: '0',
    display: 'flex',
    alignItems: 'center',
    gap: style.columnGap,
    paddingLeft: style.paddingLeft,
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
  });
  ghost.setAttribute('aria-hidden', 'true');
  ghost.dataset.morphGhost = '';
  for (const node of content) ghost.appendChild(node.cloneNode(true));
  return ghost;
}

export function useMorphButton(ref: RefObject<HTMLElement | null>, key: string | undefined, scope: string): void {
  const shown = useRef({ key, scope });
  const width = useRef<number | undefined>(undefined);
  // The icon and words as they were last drawn: what lifts away when the key changes.
  const before = useRef<readonly Node[]>([]);
  const running = useRef<Running | undefined>(undefined);
  const changed = shown.current.scope === scope && shown.current.key !== key;

  useLayoutEffect(() => {
    const el = ref.current;
    shown.current = { key, scope };
    if (!el) return;
    const old = before.current;
    before.current = Array.from(el.childNodes)
      .filter((n) => !(n instanceof HTMLElement && 'morphGhost' in n.dataset))
      .map((n) => n.cloneNode(true));
    // Any other render (a hover, the store) leaves a running motion alone.
    if (!changed) {
      if (!running.current) width.current = el.getBoundingClientRect().width;
      return;
    }
    // Where it is now: mid-motion if one runs, else as last drawn.
    const now = running.current ? el.getBoundingClientRect().width : width.current;
    finish(el, running.current);
    running.current = undefined;
    const to = el.getBoundingClientRect().width;
    width.current = to;
    if (now === undefined || reduced()) return;

    el.style.overflow = 'hidden';
    el.style.justifyContent = 'flex-start';
    el.style.position = 'relative';
    const ghost = ghostOf(old, el);
    el.appendChild(ghost);
    ghost.animate([{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(-5px)', filter: 'blur(1.5px)' }], { duration: LEAVE_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });
    for (const node of Array.from(el.children)) {
      if (node === ghost || !(node instanceof HTMLElement || node instanceof SVGElement)) continue;
      // The icon pops in (a small turn and overshoot); the words rise into place.
      if (node instanceof SVGElement) node.animate([{ opacity: 0, transform: 'scale(0.4) rotate(-40deg)' }, { opacity: 1, transform: 'scale(1.15) rotate(6deg)', offset: 0.65 }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 50, easing: POP, fill: 'backwards' });
      else node.animate([{ opacity: 0, transform: 'translateY(5px)', filter: 'blur(1.5px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: MORPH_MS - 50, delay: 50, easing: SETTLE, fill: 'backwards' });
    }
    const grow = el.animate([{ width: `${now}px` }, { width: `${to}px` }], { duration: MORPH_MS, easing: SETTLE });
    const current: Running = { width: grow, ghost };
    running.current = current;
    const done = (): void => {
      if (running.current !== current) return;
      finish(el, current);
      running.current = undefined;
      width.current = el.getBoundingClientRect().width;
    };
    grow.onfinish = done;
  });
}

/** Back to the button as it is: the copy gone, nothing left set by the motion. */
function finish(el: HTMLElement, run: Running | undefined): void {
  if (run) {
    run.width.onfinish = null;
    run.width.cancel();
    run.ghost.remove();
  }
  el.querySelectorAll('[data-morph-ghost]').forEach((g) => g.remove());
  for (const node of Array.from(el.children)) node.getAnimations().forEach((a) => a.cancel());
  el.style.removeProperty('overflow');
  el.style.removeProperty('justify-content');
  el.style.removeProperty('position');
}
