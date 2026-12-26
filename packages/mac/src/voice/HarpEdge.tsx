import { useEffect, useRef } from 'react';
import type { WaveFrame } from '../lib/dictation.js';
import { beadAt, brightAt, type HarpNow, OUTLINE, stringAt, STRINGS } from './harp.js';

/** Room around the box for the strings to swing in. */
const ROOM = 36;
const STOPS = 48;
const RING = /\s0px 0px 0px ([\d.]+)px/;

type Rgba = readonly [number, number, number, number];
const rgba = (css: string): Rgba | undefined => {
  const n = /rgba?\(([^)]+)\)/.exec(css)?.[1]?.split(/[\s,/]+/).filter(Boolean).map(Number);
  return n && n.length >= 3 ? [n[0]!, n[1]!, n[2]!, n[3] ?? 1] : undefined;
};

/** The box's outline (the ring in its box-shadow), taken over while the strings are drawn. */
function takeOutline(box: HTMLElement): { readonly color: Rgba; readonly width: number; readonly giveBack: () => void } {
  const parts = getComputedStyle(box).boxShadow.split(/,(?![^(]*\))/).map((p) => p.trim());
  const at = parts.findIndex((p) => RING.test(p));
  const ring = parts[at];
  const width = ring ? Number(RING.exec(ring)![1]) : 0.5;
  const before = box.style.boxShadow;
  if (ring) box.style.boxShadow = parts.filter((_, i) => i !== at).join(', ') || 'none';
  return { color: (ring && rgba(ring)) || [128, 128, 128, 0.35], width: Math.min(1, width), giveBack: () => (box.style.boxShadow = before) };
}

/**
 * Draws the harp on the top edge of `box`, from the recording itself, at the screen's own rate.
 * `listening` false: it closes into the outline, then says `onClosed`. Reduced motion: the edge
 * only brightens, with your voice and softly at rest.
 */
export function HarpEdge({ box, levels, listening, onClosed }: { readonly box: HTMLElement; readonly levels: () => readonly WaveFrame[]; readonly listening: boolean; readonly onClosed: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(listening);
  live.current = listening;
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const outline = takeOutline(box);
    // Its own place to be drawn in, also while it closes after the box is itself again.
    const position = box.style.position;
    box.style.position = 'relative';
    const ink = rgba(getComputedStyle(box).color) ?? [128, 128, 128, 1];
    const radius = parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mix = (k: number): string => `rgba(${outline.color.map((v, i) => (v + ((i === 3 ? 0.95 : ink[i]!) - v) * k).toFixed(i === 3 ? 3 : 0)).join(',')})`;
    const faint = (a: number): string => `rgba(${ink[0]},${ink[1]},${ink[2]},${a.toFixed(3)})`;
    const h = { t: 0, phase: 0, voice: 0, talking: 0, on: 0 };
    const started = performance.now();
    let last = started;
    let raf = 0;
    const draw = (now: number): void => {
      const dt = Math.min(64, now - last);
      last = now;
      const wave = levels();
      const frame = wave[wave.length - 1];
      const fresh = live.current && frame && now - frame.at < 400 ? frame : undefined;
      const to = fresh ? Math.min(1, 1.1 * Math.pow(fresh.level, 0.85)) : 0;
      const toward = (from: number, goal: number, ms: number): number => from + (goal - from) * (1 - Math.exp(-dt / ms));
      h.t = now - started;
      h.voice = toward(h.voice, to, to > h.voice ? 60 : 180);
      h.talking = toward(h.talking, fresh?.speaking ? 1 : 0, fresh?.speaking ? 110 : 520);
      h.on = toward(h.on, live.current ? 1 : 0, live.current ? 150 : 90);
      h.phase += (dt / 1000) * (1.4 + h.voice * 3.6);
      if (!live.current && h.on < 0.01) return closed.current();
      paint(h);
      raf = requestAnimationFrame(draw);
    };
    const paint = (n: HarpNow): void => {
      const W = box.clientWidth;
      const H = box.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      const size = [Math.round((W + 2 * ROOM) * dpr), Math.round((H + 2 * ROOM) * dpr)] as const;
      if (el.width !== size[0] || el.height !== size[1]) {
        el.width = size[0];
        el.height = size[1];
        el.style.width = `${W + 2 * ROOM}px`;
        el.style.height = `${H + 2 * ROOM}px`;
      }
      g.setTransform(dpr, 0, 0, dpr, ROOM * dpr, ROOM * dpr);
      g.clearRect(-ROOM, -ROOM, W + 2 * ROOM, H + 2 * ROOM);
      // The outline, all but its top edge: a ring lies just outside the box.
      const o = -outline.width / 2;
      const q = radius - o;
      g.beginPath();
      g.moveTo(radius, o);
      g.arcTo(o, o, o, o + q, q);
      g.arcTo(o, H - o, o + q, H - o, q);
      g.arcTo(W - o, H - o, W - o, H - o - q, q);
      g.arcTo(W - o, o, W - o - q, o, q);
      g.strokeStyle = mix(0);
      g.lineWidth = outline.width;
      g.stroke();
      const span = W - 2 * radius;
      const string = (l: number): void => {
        g.beginPath();
        for (let px = 0; px <= span; px += 3) g.lineTo(radius + px, o + (still ? 0 : stringAt(l, px / span, n)));
        g.lineTo(W - radius, o);
      };
      const shade = (color: (k: number) => string, l: number): CanvasGradient => {
        const s = g.createLinearGradient(radius, 0, W - radius, 0);
        for (let i = 0; i <= STOPS; i++) s.addColorStop(i / STOPS, color(Math.min(1, Math.max(brightAt(l, i / STOPS, n), l === OUTLINE ? beadAt(i / STOPS, n).light : 0))));
        return s;
      };
      if (!still) {
        g.lineWidth = 1;
        for (let l = 0; l < STRINGS; l++) {
          if (l === OUTLINE) continue;
          string(l);
          g.strokeStyle = shade((k) => faint(k * (0.62 - Math.abs(l - (STRINGS - 1) / 2) * 0.1)), l);
          g.stroke();
        }
      }
      string(OUTLINE);
      g.lineWidth = outline.width;
      g.strokeStyle = shade(mix, OUTLINE);
      g.stroke();
      g.lineWidth = 1.6;
      g.strokeStyle = shade((k) => faint(0.7 * k * k), OUTLINE);
      g.stroke();
      // The bead: the line itself, thicker in the middle and thin again at its ends.
      if (n.talking > 0.98) return;
      const lens = (side: 1 | -1, px: number): void => g.lineTo(radius + px, o + (still ? 0 : stringAt(OUTLINE, px / span, n)) + (side * (still ? 1 : beadAt(px / span, n).thick)) / 2);
      g.beginPath();
      for (let px = 0; px <= span; px += 3) lens(-1, px);
      for (let px = span; px >= 0; px -= 3) lens(1, px);
      g.closePath();
      g.fillStyle = shade((k) => faint(k), OUTLINE);
      g.fill();
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      outline.giveBack();
      box.style.position = position;
    };
  }, [box, levels]);
  return <canvas ref={canvas} aria-hidden="true" style={{ position: 'absolute', top: -ROOM, left: -ROOM, zIndex: 3, pointerEvents: 'none' }} />;
}
