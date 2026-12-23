import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { reducedMotion } from '../lib/reduced-motion.js';
import { GLIDE_MS, type Point, between, glidable, glideEase, turnedBack, withCorners } from './plan-layout.js';

/** The lines gliding now: all of them drawn once a frame, together. */
const gliding = new Set<(now: number) => void>();
let frame = 0;
function draw(now: number): void {
  frame = 0;
  // In this frame, never one or two behind the cards (a plain update may wait past the paint).
  flushSync(() => {
    for (const step of [...gliding]) step(now);
  });
  if (gliding.size && !frame) frame = requestAnimationFrame(draw);
}
function glide(step: (now: number) => void): () => void {
  gliding.add(step);
  if (!frame) frame = requestAnimationFrame(draw);
  return () => void gliding.delete(step);
}

const sigOf = (points: readonly Point[]): string => points.map((p) => `${p.x},${p.y}`).join(' ');

/**
 * A plan line's points as drawn: when the plan is re-laid (a milestone folding or opening, a task
 * finishing), they glide to their new place on the cards' curve and clock, so a line stays fixed to
 * the cards it joins instead of jumping ahead of them. Sent back half way, it goes back from where
 * it is, in as long as the cards take (turnedBack). A line whose shape changes (more corners, or
 * a stretch turning) can't glide: it moves at once and `reshaped` counts up, for it to wait out the
 * glide hidden and fade back in. With Reduce Motion, lines move at once. A line that's `away` (faded
 * out in a milestone drawn without its lines) stays where it was, and is in its place when it's back.
 */
export function useGlide(target: readonly Point[], away = false): { readonly points: readonly Point[]; readonly reshaped: number } {
  const sig = sigOf(target);
  const [points, setPoints] = useState(target);
  const [reshaped, setReshaped] = useState(0);
  // What's on screen now (mid-glide too: a new layout glides on from there), and the layout it's heading to.
  const shown = useRef(target);
  const heading = useRef(sig);
  // The glide under way: where it set out from, how long it takes (a share of GLIDE_MS) and how far it is.
  const wasAway = useRef(away);
  const going = useRef({ from: sig, share: 1, k: 1 });

  // Before paint, so the first frame of a new layout still shows the line where it was.
  useLayoutEffect(() => {
    if (away || heading.current === sig) return;
    if (wasAway.current) {
      going.current = { from: sig, share: 1, k: 1 };
      heading.current = sig;
      shown.current = target;
      setPoints(target);
      return;
    }
    const was = going.current;
    const share = was.k < 1 && was.from === sig ? turnedBack(was.k, was.share) : 1;
    going.current = { from: heading.current, share, k: 0 };
    heading.current = sig;
    const from = withCorners(shown.current, target);
    const to = withCorners(target, from);
    if (reducedMotion() || !glidable(from, to)) {
      going.current.k = 1;
      shown.current = target;
      setPoints(target);
      if (!reducedMotion()) setReshaped((n) => n + 1);
      return;
    }
    // The cards' transitions start at this frame's time (not now, after a long commit): so does the glide.
    const frameTime = document.timeline?.currentTime;
    const start = typeof frameTime === 'number' ? frameTime : performance.now();
    const step = (now: number): void => {
      const k = Math.max(0, Math.min(1, (now - start) / (GLIDE_MS * share)));
      const at = k < 1 ? between(from, to, glideEase(k)) : target;
      going.current.k = k;
      shown.current = at;
      setPoints(at);
      if (k === 1) gliding.delete(step);
    };
    return glide(step);
  }, [sig, away]);
  useLayoutEffect(() => {
    wasAway.current = away;
  }, [away]);

  return { points, reshaped };
}
