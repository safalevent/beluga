import { createContext } from 'react';

/**
 * What the chat remembers of its live previews, so a long conversation stays light:
 *
 * - `PreviewRecency`: whether a block is in one of the conversation's last turns (ChatLog sets it
 *   per row). One from an earlier turn starts paused, as its last picture, and runs nothing until
 *   you ask for it live. Anywhere else (Files) it's always live.
 * - How tall each preview was and its newest picture (this window's session): a block that
 *   scrolls back into view, or starts paused, takes its place at once, so nothing jumps.
 *
 * Tiny on purpose: the chat imports it without loading anything of the previews.
 */

export const PreviewRecency = createContext(true);

/** How many turns back previews start live (this one and the one before it). */
export const LIVE_TURNS = 2;

/** The first row of the last `LIVE_TURNS` turns: rows from there on are recent. `mine(i)`: row i is your message. */
export function recentFrom(count: number, mine: (i: number) => boolean, turns = LIVE_TURNS): number {
  let seen = 0;
  for (let i = count - 1; i >= 0; i--) {
    if (mine(i) && ++seen === turns) return i;
  }
  return 0;
}

/** At most this many pictures are kept in memory (the newest). */
const KEEP_PICTURES = 24;
const heights = new Map<string, number>();
const pictures = new Map<string, string>();

export const memoryKey = (wsId: string, ref: unknown, pick?: string): string => `${wsId}\0${JSON.stringify(ref)}\0${pick ?? ''}`;

export function rememberHeight(key: string, height: number): void {
  heights.set(key, height);
}

export const heightOf = (key: string): number | undefined => heights.get(key);

/** A drawing's picture (a PNG data URL), the newest kept. */
export function rememberPicture(key: string, png: string): void {
  pictures.delete(key);
  pictures.set(key, png);
  while (pictures.size > KEEP_PICTURES) pictures.delete(pictures.keys().next().value!);
}

export const pictureOf = (key: string): string | undefined => pictures.get(key);

/** Paused previews you asked to see live (this session): they stay live when they scroll back. */
const woken = new Set<string>();
export const wake = (key: string): void => void woken.add(key);
export const isAwake = (key: string): boolean => woken.has(key);
