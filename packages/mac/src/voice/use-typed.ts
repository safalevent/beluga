import { useEffect, useRef, useState } from 'react';
import { type Glyph, regraph, typed } from '@beluga/shared/voice-glyphs.js';

let ids = 0;
const nextId = (): number => ++ids;

/** The text's letters that show now: they come one by one, at your voice's pace (voice-glyphs.ts). `atOnce`: all of them, as they are. `quick`: you're done speaking, the rest runs in. */
export function useTyped(text: string, atOnce = false, quick = false): readonly Glyph[] {
  const all = useRef<readonly Glyph[]>([]);
  const count = useRef(0);
  const [shown, setShown] = useState<readonly Glyph[]>([]);
  useEffect(() => {
    // What shows stays, wherever new letters came between.
    const last = all.current[Math.floor(count.current) - 1];
    all.current = regraph(all.current, text, nextId);
    const at = last ? all.current.findIndex((g) => g.id === last.id) : -1;
    count.current = atOnce ? all.current.length : Math.max(at + 1, Math.min(count.current, all.current.length));
    setShown(all.current.slice(0, Math.floor(count.current)));
    let raf = 0;
    let before = performance.now();
    const step = (now: number): void => {
      const was = Math.floor(count.current);
      count.current = typed(count.current, all.current.length, Math.min(80, now - before), quick);
      before = now;
      if (Math.floor(count.current) !== was) setShown(all.current.slice(0, Math.floor(count.current)));
      if (count.current < all.current.length) raf = requestAnimationFrame(step);
    };
    if (count.current < all.current.length) raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [text, atOnce, quick]);
  return shown;
}
