import { useLayoutEffect, useRef } from 'react';
import s from './voicepill.module.css';

/**
 * The pill's outline, one line all around: a small tab with the bars that melts into the wider line of
 * words under it. It follows the size of what it's in as that changes, so nothing is drawn while nothing moves.
 */

/** The tab around the bars, and how tall the line of words is under it. */
export const TAB = 119;
export const LINE = 30;
/** The corners: outside ones of a plain shape, of the tab and of the line, and the soft inside ones between them. */
interface Corners {
  readonly plain: number;
  readonly top: number;
  readonly side: number;
  readonly inner: number;
}
export const CORNERS = { round: { plain: 18, top: 14, side: 15, inner: 11 }, square: { plain: 9, top: 8, side: 8, inner: 7 } } as const satisfies Record<string, Corners>;
/** The narrowest pill the curves fit in whole. Any narrower and they'd be kinks; any later and the dark beside the bars is empty. */
export const curvesFrom = (c: Corners): number => TAB + 2 * (c.side + c.inner) + 2;
/** How quickly the shoulders come and go (ms). */
const EASE_MS = 100;

type Point = readonly [number, number];
/** Points along the top left corner: enough that a line between two of them looks round. */
const POINTS = 40;

/** A quarter circle around (cx, cy), from one angle to another (in quarter turns), as many points as it's long. */
function arc(cx: number, cy: number, r: number, from: number, to: number): Point[] {
  const n = Math.max(2, Math.ceil(r));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / n) * Math.PI) / 2;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  });
}

/** The same line with POINTS points, evenly along it. */
function even(line: readonly Point[]): Point[] {
  const at = [0];
  for (let i = 1; i < line.length; i++) at.push(at[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]));
  const all = at.at(-1)!;
  let i = 1;
  return Array.from({ length: POINTS }, (_, k) => {
    const want = (all * k) / (POINTS - 1);
    while (i < line.length - 1 && at[i]! < want) i++;
    const f = at[i]! > at[i - 1]! ? (want - at[i - 1]!) / (at[i]! - at[i - 1]!) : 0;
    const [a, b] = [line[i - 1]!, line[i]!];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  });
}

/**
 * The outline at this size. `shoulders`: 0 (one plain rounded shape) to 1 (the tab over the line); between
 * them each point of the one corner is on its way to the same point of the other, so it never folds over.
 */
export function pillPath(w: number, h: number, shoulders: number, c: Corners = CORNERS.round): string {
  const x = (w - TAB) / 2;
  const y = h - LINE;
  const plain = Math.min(c.plain, h / 2, w / 2);
  const low = plain + (Math.min(c.side, h / 2) - plain) * shoulders;
  const round = (): Point[] => arc(plain, plain, plain, 2, 3);
  const stepped = (): Point[] => {
    const fits = Math.min(1, x / (c.side + c.inner));
    const side = c.side * fits;
    const top = Math.min(c.top, y * 0.6);
    const inner = Math.min(c.inner * fits, y - top);
    return [...arc(side, y + side, side, 2, 3), ...arc(x - inner, y - inner, inner, 1, 0), ...arc(x + top, top, top, 2, 3)];
  };
  let corner: readonly Point[];
  if (shoulders <= 0 || x < 1 || y < 1) corner = round();
  else if (shoulders >= 1) corner = stepped();
  else {
    const to = even(stepped());
    corner = even(round()).map((p, i) => [p[0] + (to[i]![0] - p[0]) * shoulders, p[1] + (to[i]![1] - p[1]) * shoulders]);
  }
  const say = ([px, py]: Point): string => `${px.toFixed(2)} ${py.toFixed(2)}`;
  const left = corner.map(say);
  const right = corner.map(([px, py]) => say([w - px, py])).reverse();
  return `M${left.join('L')}L${right.join('L')}V${h - low}A${low} ${low} 0 0 1 ${w - low} ${h}H${low}A${low} ${low} 0 0 1 0 ${h - low}Z`;
}

export function PillShape({ shoulders, corners }: { readonly shoulders: boolean; readonly corners: Corners }) {
  const its = useRef(corners);
  its.current = corners;
  const path = useRef<SVGPathElement>(null);
  const at = useRef(0);
  const size = useRef({ w: 0, h: 0 });
  const draw = (): void => {
    if (size.current.w > 0) path.current?.setAttribute('d', pillPath(size.current.w, size.current.h, at.current, its.current));
  };
  useLayoutEffect(() => {
    const el = path.current!.ownerSVGElement!.parentElement!;
    size.current = { w: el.offsetWidth, h: el.offsetHeight };
    draw();
    const watch = new ResizeObserver(([e]) => {
      size.current = { w: e!.contentRect.width, h: e!.contentRect.height };
      draw();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    const to = shoulders ? 1 : 0;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let before = performance.now();
    const step = (now: number): void => {
      at.current = still ? to : at.current + (to - at.current) * (1 - Math.exp(-Math.min(64, now - before) / EASE_MS));
      before = now;
      if (Math.abs(to - at.current) < 0.004) at.current = to;
      draw();
      if (at.current !== to) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [shoulders, corners]);
  return (
    <svg className={s.shape} aria-hidden="true">
      <path ref={path} />
    </svg>
  );
}
