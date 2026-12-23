import { useEffect, useLayoutEffect, useRef } from 'react';
import { cx } from '../components/ui.js';
import { movingFrom } from '@beluga/shared/voice-glyphs.js';
import { useTyped } from '../voice/use-typed.js';
import s from './teleprompter.module.css';

/**
 * Your last words on one line in the open pill, like a teleprompter: each letter settling into
 * place. A short line sits in the middle, under the bars; a longer one glides left, its older words fading out there. Nothing jumps: when letters come, go or change, the ones there stay where they
 * are and the whole line glides on from there.
 */

/** Letters kept on the line: more than fit in view. */
const KEPT = 110;
/** How soon the line catches up (ms): slow enough to read. */
const GLIDE_MS = 210;
/** While it still fits, it keeps up with the pill growing around it (voicepill.module.css). */
const FITS_MS = 60;

const still = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Teleprompter({ text, quiet, away, fromStart, onWidth }: { readonly text: string; readonly quiet?: boolean; readonly away?: boolean; /** A short line starts at the left, after a mark. */ readonly fromStart?: boolean; /** How much room its line takes now (px). */ readonly onWidth?: (width: number) => void }) {
  const view = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const letters = useTyped(text.slice(movingFrom(text)), quiet || still()).slice(-KEPT);
  /** Where the line is, and where one of its letters was, to hold it there. */
  const x = useRef<number | undefined>(undefined);
  const held = useRef<ReadonlyMap<number, number>>(new Map());

  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const now = new Map<number, number>();
    for (const c of Array.from(el.children) as HTMLElement[]) now.set(Number(c.dataset.id), c.offsetLeft);
    // The newest letter that was here before stays put.
    if (x.current !== undefined) {
      const same = letters.findLast((l) => held.current.has(l.id));
      x.current = same ? x.current + held.current.get(same.id)! - now.get(same.id)! : undefined;
    }
    held.current = now;
    onWidth?.(Math.min(el.offsetWidth, view.current!.clientWidth));
    place();
  }, [letters]);

  const goal = (): number => {
    const free = view.current!.clientWidth - line.current!.offsetWidth;
    return free < 0 ? free : fromStart ? 0 : free / 2;
  };
  const place = (): void => {
    if (!line.current || !view.current) return;
    x.current ??= goal();
    view.current.classList.toggle(s.over!, x.current < -1);
    line.current.style.transform = `translate3d(${x.current.toFixed(2)}px, 0, 0)`;
  };

  useEffect(() => {
    let raf = 0;
    let before = performance.now();
    const calm = still();
    const step = (now: number): void => {
      const dt = Math.min(64, now - before);
      before = now;
      if (line.current && view.current && x.current !== undefined) {
        const to = goal();
        x.current = calm ? to : x.current + (to - x.current) * (1 - Math.exp(-dt / (to < 0 ? GLIDE_MS : FITS_MS)));
        place();
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div ref={view} className={cx(s.view, (away || !text) && s.away, quiet && s.quiet)}>
      <span className={s.said}>{text}</span>
      <span ref={line} className={s.line} aria-hidden="true">
        {letters.map((l) => (
          <span key={l.id} data-id={l.id} className={s.letter}>
            {l.text}
          </span>
        ))}
      </span>
    </div>
  );
}
