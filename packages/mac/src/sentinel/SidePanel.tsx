import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ResizeHandle, useWindowWidth } from '../layout/panel/ResizeHandle.js';
import home from './home.module.css';

const WIDTH_MIN = 320;
const WIDTH_STEP = 24;
const readWidth = (key: string, usual: number): number => {
  try {
    const w = Number(localStorage.getItem(key));
    return Number.isFinite(w) && w > 0 ? w : usual;
  } catch {
    return usual;
  }
};
/** At most 60% of the window (and 760 pt), so the page beside it keeps room. */
const fitWidth = (w: number, windowWidth: number): number => Math.round(Math.max(WIDTH_MIN, Math.min(w, Math.min(760, windowWidth * 0.6))));

/** When a panel last went: from one page's straight to another's, it doesn't slide in again. */
let closedAt = 0;
const REDOCK_MS = 600;

/**
 * A panel beside the page: a dashboard's widgets, a sentinel's Details. It slides in from the right,
 * the page making room; its left edge resizes it. `keep`, `wide`: where its width is kept, and what
 * it is at first.
 */
export function SidePanel({ children, label, keep: key, wide }: { children: ReactNode; label: string; keep: string; wide: number }) {
  const panel = useRef<HTMLElement>(null);
  const [opening, setOpening] = useState(() => Date.now() - closedAt > REDOCK_MS);
  useEffect(() => () => void (closedAt = Date.now()), []);
  const windowWidth = useWindowWidth();
  const [width, setWidth] = useState(() => readWidth(key, wide));
  const latest = useRef(width);
  const set = (w: number): void => {
    latest.current = w;
    setWidth(w);
  };
  const keep = (w: number = latest.current): void => {
    try {
      localStorage.setItem(key, String(fitWidth(w, window.innerWidth)));
    } catch {
      // Not kept: it still has this width now.
    }
  };
  return (
    <aside ref={panel} className={home.panel} data-opening={opening || undefined} onAnimationEnd={(e) => e.target === e.currentTarget && setOpening(false)} style={{ width: fitWidth(width, windowWidth) }} aria-label={label}>
      <ResizeHandle
        axis="x"
        label={`Resize ${label}`}
        className={home.panelEdge}
        onMove={(x) => {
          const r = panel.current?.getBoundingClientRect();
          if (r) set(fitWidth(r.right - x, window.innerWidth));
        }}
        onEnd={() => keep()}
        onReset={() => {
          set(wide);
          keep(wide);
        }}
        onStep={(dir) => {
          const w = fitWidth(latest.current + dir * WIDTH_STEP, window.innerWidth);
          set(w);
          keep(w);
        }}
      />
      {/* Its own width while it slides in, so what is in it doesn't squeeze and re-wrap on the way. */}
      <div className={home.panelInner} style={{ width: fitWidth(width, windowWidth) }}>
        {children}
      </div>
    </aside>
  );
}
