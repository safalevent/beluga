/**
 * The harp (BLG-1778): the message box's own top edge as strings, while it listens. You talk and they
 * swing with your voice; you're quiet and they are one line again, with a bead of light resting in its
 * middle that swells slowly, like a heart: it still listens. At both corners every string is the box's outline again: in place, colour and width.
 * Numbers only (0 to 1 across the edge → points), so it can be tested and drawn anywhere.
 */

export const STRINGS = 6;
/** The one that is the outline itself; the others fan out from it. */
export const OUTLINE = 2;

export interface HarpNow {
  /** ms, any clock. */
  readonly t: number;
  /** How far the strings have swung (it runs faster while you talk). */
  readonly phase: number;
  /** Your voice, smoothed, 0 to 1. */
  readonly voice: number;
  /** 1 while you talk, 0 at rest, gliding between. */
  readonly talking: number;
  /** 0 to 1: it opens when it starts to listen, and closes after. */
  readonly on: number;
}

const bell = (x: number, sharp: number): number => Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, x))), sharp);
const hump = (d: number, width: number): number => Math.exp(-(d * d) / (2 * width * width));

const BEAT_MS = 2_600;
/** A slow heart: one full beat, a softer one after it, then rest. 0 to 1. */
export function heartbeat(t: number): number {
  const p = (((t % BEAT_MS) + BEAT_MS) % BEAT_MS) / BEAT_MS;
  return Math.min(1, hump(p - 0.24, 0.085) + 0.5 * hump(p - 0.5, 0.1));
}

/** How far string `l` is from the outline at `x`, in points (up is negative). */
export function stringAt(l: number, x: number, h: HarpNow): number {
  const fan = l - (STRINGS - 1) / 2;
  return h.on * bell(x, 1.8) * h.voice * (fan * 5.6 + 11 * Math.sin(x * Math.PI * (2 + l) - h.phase * (2.2 + l * 0.35) + l) * (0.5 + 0.5 * Math.sin(h.phase * 0.9 + l * 1.7)));
}

/** The bead at `x`, while you're quiet: how bright (0 to 1), and how much it thickens the line, in points. */
export function beadAt(x: number, h: HarpNow): { readonly light: number; readonly thick: number } {
  const beat = heartbeat(h.t);
  const there = h.on * (1 - h.talking);
  return { light: there * (0.88 + 0.12 * beat) * hump(x - 0.5, 0.085 + 0.045 * beat), thick: there * (1.1 + 2.1 * beat) * hump(x - 0.5, 0.055 + 0.035 * beat) };
}

/** How bright string `l` is at `x`: 0 as the outline, 1 as the text. */
export function brightAt(l: number, x: number, h: HarpNow): number {
  return h.on * Math.min(1, h.voice * 2.6) * bell(x, l === OUTLINE ? 1.1 : 1.5);
}
