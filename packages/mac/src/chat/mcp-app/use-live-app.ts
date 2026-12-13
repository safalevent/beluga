import { type RefObject, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { StepSummary } from '@beluga/shared/steps.js';
import { scrollerOf } from '../../layout/arrange-drag.js';
import { LiveApps, type Place } from './live-apps.js';

/** How far past the edge of the chat an app counts as near: it opens before you scroll to it. */
const NEAR_PX = 300;

/** How long no app comes or goes before the ones on the screen open. */
const CALM_MS = 120;

/** The window's apps, in every chat it shows. */
const apps = new LiveApps();
let lastId = 0;
let settling: ReturnType<typeof setTimeout> | undefined;

/** Whether the app drawn in `box` has its frame now, and how you ask for it. `waits`: it opens only when you ask. */
export function useLiveApp(box: RefObject<HTMLElement | null>, waits: StepSummary['appWaits']): { live: boolean; open: () => void } {
  const [id] = useState(() => `app-${++lastId}`);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    apps.add(id, () => el.contains(document.activeElement) || isFullscreen(el));
    const stop = watchPlace(el, (place) => {
      apps.see(id, place);
      settleSoon();
    });
    return () => {
      stop();
      apps.remove(id);
      settleSoon();
    };
  }, [id, box]);
  // After the effect above, which adds it.
  useEffect(() => {
    if (waits === 'close') apps.close(id);
    else apps.setAuto(id, !waits);
    settleSoon();
  }, [id, waits]);
  const live = useSyncExternalStore(
    useCallback((tell) => apps.subscribe(tell), []),
    () => apps.isLive(id),
  );
  return { live, open: useCallback(() => apps.open(id), [id]) };
}

/**
 * What you read stays where it is when an app above it, or one that crosses the edge over it, opens
 * or changes its height. The chat's list does this for a whole row above its edge, not inside a row
 * that crosses it, and one row can hold many apps.
 */
export function useSteadyScroll(box: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = box.current;
    const scroller = el && scrollerOf(el);
    const row = el?.closest('[data-index]');
    if (!scroller || !row) return;
    let height = el.getBoundingClientRect().height;
    // A page scrolls by whole pixels: the rest of one waits for the next change, or it adds up.
    let rest = 0;
    const watch = new ResizeObserver(() => {
      // Its place in the chat is empty meanwhile, and the same again after.
      if (isFullscreen(el)) return;
      const now = el.getBoundingClientRect();
      const grew = now.height - height;
      height = now.height;
      const edge = scroller.getBoundingClientRect().top;
      if (!grew || now.top >= edge || row.getBoundingClientRect().bottom <= edge) return;
      // The app you work in, in part out of sight: what you read is in it.
      if (now.bottom - grew > edge && el.contains(document.activeElement)) return;
      const from = scroller.scrollTop;
      const to = from + grew + rest;
      scroller.scrollTop = to;
      rest = to - scroller.scrollTop;
      // The end of the chat, not a part of a pixel.
      if (Math.abs(rest) >= 1) rest = 0;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [box]);
}

const isFullscreen = (box: HTMLElement): boolean => box.querySelector('[data-mode="fullscreen"]') !== null;

/** Says where `el` is in the chat that scrolls it, now and each time that changes. */
function watchPlace(el: HTMLElement, tell: (place: Place) => void): () => void {
  const root = scrollerOf(el) ?? null;
  const within = { on: false, near: false };
  const watchers = (['on', 'near'] as const).map((edge) => {
    const watcher = new IntersectionObserver(
      (entries) => {
        within[edge] = entries.at(-1)!.isIntersecting;
        tell(within.on ? 'on' : within.near ? 'near' : 'away');
      },
      { root, rootMargin: edge === 'near' ? `${NEAR_PX}px 0px` : '0px' },
    );
    watcher.observe(el);
    return watcher;
  });
  return () => watchers.forEach((w) => w.disconnect());
}

/**
 * Weighs the apps against each other once their places hold still: all the places of one look at
 * the screen count together, and the apps you scroll past in one go don't each load their page.
 */
function settleSoon(): void {
  clearTimeout(settling);
  settling = setTimeout(() => apps.settle(), CALM_MS);
}
