import { z } from 'zod';

/**
 * Something too big for one frame of the account's link, in pieces (mirror.ts). A frame leaves an
 * item over about 1.5 MB out without a word, so what goes is cut well under it; the other side puts
 * the pieces together, and one that lost a piece is sent whole again with the next compare.
 */

const PIECE = 700 * 1024;
/** What one answer carries at most: the rest goes with the next compare, so a first meeting never holds the link. */
export const ANSWER_MAX = 8 * 1024 * 1024;
/** Things half here, at most: the oldest goes. */
const HALF_MOST = 20;

export const Part = z.object({ id: z.string().min(1).max(300), v: z.string().min(1).max(80), i: z.number().int().min(0).max(999), of: z.number().int().min(1).max(1000), d: z.string().max(PIECE + 16) });
export type Part = z.infer<typeof Part>;

export function partsOf(id: string, v: string, text: string): Part[] {
  const of = Math.max(1, Math.ceil(text.length / PIECE));
  return Array.from({ length: of }, (_, i) => ({ id, v, i, of, d: text.slice(i * PIECE, (i + 1) * PIECE) }));
}

/** The pieces of each thing until all of them are here. */
export class Pieces {
  private readonly half = new Map<string, Map<number, string>>();

  /** One more piece, from that computer. → the whole, once this was the last. */
  add(from: string, p: Part): string | undefined {
    if (p.i >= p.of) return undefined;
    if (p.of === 1) return p.d;
    const key = JSON.stringify([from, p.id, p.v, p.of]);
    const had = this.half.get(key) ?? new Map<number, string>();
    had.set(p.i, p.d);
    this.half.delete(key);
    if (had.size === p.of) return Array.from({ length: p.of }, (_, i) => had.get(i)!).join('');
    this.half.set(key, had);
    for (const old of [...this.half.keys()].slice(0, Math.max(0, this.half.size - HALF_MOST))) this.half.delete(old);
    return undefined;
  }
}
