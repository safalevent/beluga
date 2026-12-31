/**
 * Whether you are at the computer: its keyboard or mouse was just used and its screen isn't locked
 * (src-tauri/src/presence.rs). Only how long ago, never what you typed. In a browser, and where the
 * system can't say, this window's own input stands in for it.
 */
export interface Presence {
  /** When the computer was last used. */
  readonly usedAt: number;
  readonly locked: boolean;
}

/** Used within this long: you're there. Reading something else without a touch for longer only makes a whale wait for your next move. */
const THERE_MS = 60_000;
export const atComputer = (p: Presence, now = Date.now()): boolean => !p.locked && now - p.usedAt < THERE_MS;
export const usedSince = (p: Presence, at: number): boolean => !p.locked && p.usedAt > at;
