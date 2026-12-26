import { useEffect, useRef } from 'react';
import { PILL_BARS, PILL_KEEP_MS, pillEase, type PillLevel, pillTarget } from '@beluga/shared/voice-pill.js';
import { cx } from '../components/ui.js';
import s from './voice-pill.module.css';

/**
 * Your voice as a small dark pill (BLG-1778, BLG-1780): white bars that ripple out from the middle,
 * in the message box's strip and over other apps. Drawn on a canvas at the screen's own rate, read
 * straight from the recording, never through React. Reduced motion: the bars follow your voice
 * in place, without the ripple or the waiting wave. The same movement can be one flowing line, or dots.
 */

export type VoiceMotion = 'bars' | 'wave' | 'dots';
type Draw = (ctx: CanvasRenderingContext2D, values: Float32Array, h: number) => void;
const alphaAt = (i: number): number => {
  const d = Math.abs(i - (PILL_BARS - 1) / 2) / ((PILL_BARS - 1) / 2);
  return 0.95 - 0.55 * d * d;
};

const BAR = 3;
const GAP = 3;
const WIDTH = PILL_BARS * (BAR + GAP) - GAP;

const drawBars: Draw = (ctx, values, h) => {
  for (let i = 0; i < PILL_BARS; i++) {
    const height = BAR + values[i]! * (h - BAR);
    ctx.globalAlpha = alphaAt(i);
    ctx.beginPath();
    ctx.roundRect(i * (BAR + GAP), (h - height) / 2, BAR, height, BAR / 2);
    ctx.fill();
  }
};
/** One line through the middle, each swing as high as its bar would be. */
const drawWave: Draw = (ctx, values, h) => {
  const y = (i: number): number => h / 2 + (i % 2 ? 1 : -1) * values[i]! * (h / 2 - 1.5);
  const x = (i: number): number => 1 + (i * (WIDTH - 2)) / (PILL_BARS - 1);
  ctx.globalAlpha = 0.95;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x(0), h / 2);
  for (let i = 1; i < PILL_BARS; i++) {
    const mid = (x(i - 1) + x(i)) / 2;
    ctx.bezierCurveTo(mid, i === 1 ? h / 2 : y(i - 1), mid, i === PILL_BARS - 1 ? h / 2 : y(i), x(i), i === PILL_BARS - 1 ? h / 2 : y(i));
  }
  ctx.stroke();
};
/** Every other one a dot that swells. */
const drawDots: Draw = (ctx, values, h) => {
  for (let i = 1; i < PILL_BARS; i += 3) {
    ctx.globalAlpha = alphaAt(i);
    ctx.beginPath();
    ctx.arc(i * (BAR + GAP) + BAR / 2, h / 2, 1.8 + values[i]! * (Math.max(4, Math.min(h / 2, 8)) - 1.8), 0, Math.PI * 2);
    ctx.fill();
  }
};
const DRAW: Readonly<Record<VoiceMotion, Draw>> = { bars: drawBars, wave: drawWave, dots: drawDots };

export function VoicePill({ levels, listening, className, motion = 'bars', color = '#fff' }: { readonly levels: () => readonly PillLevel[]; readonly listening: boolean; readonly className?: string; readonly motion?: VoiceMotion; readonly color?: string }) {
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
      // The first frame's time can be from just before it was made.
      const dt = Math.max(0, Math.min(64, now - last));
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
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      for (let i = 0; i < PILL_BARS; i++) {
        const to = still && !on.current ? 0.1 : pillTarget(i, now, flat, on.current);
        bars[i] = pillEase(bars[i]!, to, dt);
      }
      DRAW[motion](ctx, bars, h);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [levels, motion, color]);
  return (
    <span className={cx(s.pill, className)} aria-hidden="true">
      <canvas ref={canvas} className={s.bars} style={{ width: WIDTH }} />
    </span>
  );
}
