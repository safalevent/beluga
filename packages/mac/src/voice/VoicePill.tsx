import { useEffect, useRef } from 'react';
import { PILL_BARS, PILL_KEEP_MS, pillEase, type PillLevel, pillTarget } from '@beluga/shared/voice-pill.js';
import { cx } from '../components/ui.js';
import s from './voice-pill.module.css';

/**
 * Your voice as a small dark pill (BLG-1778, BLG-1780): white bars that ripple out from the middle,
 * in the message box's strip and over other apps. Drawn on a canvas at the screen's own rate, read
 * straight from the recording, never through React. Reduced motion: the bars follow your voice
 * in place, without the ripple or the waiting wave.
 */

const BAR = 3;
const GAP = 3;
const WIDTH = PILL_BARS * (BAR + GAP) - GAP;

export function VoicePill({ levels, listening, className }: { readonly levels: () => readonly PillLevel[]; readonly listening: boolean; readonly className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const on = useRef(listening);
  on.current = listening;
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const bars = new Float32Array(PILL_BARS);
    let raf = 0;
    let last = performance.now();
    const draw = (now: number): void => {
      const dt = Math.min(64, now - last);
      last = now;
      const dpr = window.devicePixelRatio || 1;
      const h = el.clientHeight;
      if (el.width !== Math.round(WIDTH * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(WIDTH * dpr);
        el.height = Math.round(h * dpr);
      }
      const recent = levels().filter((l) => l.at > now - PILL_KEEP_MS);
      const flat: readonly PillLevel[] = still && recent.length ? [{ at: 0, level: recent[recent.length - 1]!.level }] : recent;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, WIDTH, h);
      ctx.fillStyle = '#fff';
      for (let i = 0; i < PILL_BARS; i++) {
        const to = still && !on.current ? 0.1 : pillTarget(i, now, flat, on.current);
        const v = (bars[i] = pillEase(bars[i]!, to, dt));
        const height = BAR + v * (h - BAR);
        const d = Math.abs(i - (PILL_BARS - 1) / 2) / ((PILL_BARS - 1) / 2);
        ctx.globalAlpha = 0.95 - 0.55 * d * d;
        ctx.beginPath();
        ctx.roundRect(i * (BAR + GAP), (h - height) / 2, BAR, height, BAR / 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [levels]);
  return (
    <span className={cx(s.pill, className)} aria-hidden="true">
      <canvas ref={canvas} className={s.bars} style={{ width: WIDTH }} />
    </span>
  );
}
