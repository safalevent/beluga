import { existsSync } from 'node:fs';
import { z } from 'zod';
import { COVER_OVER_MS } from '../core/sentinel/cover.js';
import { readJson } from '../net/mesh/files.js';

/**
 * What a computer remembers of the factory that covers for it (cover-home.ts), in
 * ~/.beluga/sentinel-cover.json. Each field reads by itself: one that doesn't is empty, and never
 * takes the others, or what is said to the factory, with it.
 */

const ID = /^[\w-]{1,80}$/;
const ids = z
  .array(z.unknown())
  .catch([])
  .transform((list) => [...new Set(list.filter((x): x is string => typeof x === 'string' && ID.test(x)))]);
const time = z.number().optional().catch(undefined);

/** A factory that covered before, until it has said what it did. */
const Before = z.object({
  factory: z.string().min(1),
  /** The sentinels it had. */
  known: ids,
  /** Those it may still run: they change something, so they wait here. */
  holds: ids,
  /** By then it has let go of them, heard or not (cover.ts COVER_OVER_MS). */
  until: z.number(),
});
export type Before = z.infer<typeof Before>;

const Kept = z.object({
  /** The factory the copies are on, and the sentinels it has. */
  factory: z.string().catch(''),
  known: ids,
  /** When this computer gave them up (it quit or slept), until the factory has answered again. */
  gaveAt: time,
  since: time,
  /** What this computer has from there and hasn't said so yet. */
  took: ids,
  tookLeft: ids,
  before: z
    .array(z.unknown())
    .catch([])
    .transform((list) => list.flatMap((b) => ((r) => (r.success ? [r.data] : []))(Before.safeParse(b)))),
  /** Other computers of yours that keep some of these sentinels and don't tell the factory when they are on, by their address: when they were last seen, and which. */
  silent: z.record(z.string(), z.object({ at: z.number(), ids }).nullable().catch(null)).catch({}).transform((all) => Object.fromEntries(Object.entries(all).flatMap(([k, v]) => (v ? [[k, v] as const] : [])))),
});
export type CoverKept = Readonly<z.infer<typeof Kept>>;

export const NOTHING_KEPT: CoverKept = Kept.parse({});

/** The sentinels a factory may still run and that change something, by the record alone: for the time (or the Beluga) with no word from it to be had. */
export const stillThere = (kept: CoverKept, now: number): ReadonlySet<string> =>
  new Set([...(kept.gaveAt !== undefined && now < kept.gaveAt + COVER_OVER_MS ? kept.known : []), ...kept.before.flatMap((b) => (now < b.until ? b.holds : []))]);

/** The record as it was saved. `lost`: there is one, and nothing of it reads: what the factory has isn't known any more. */
export function readKept(file: string | null): { readonly kept: CoverKept; readonly lost: boolean } {
  if (!file || !existsSync(file)) return { kept: NOTHING_KEPT, lost: false };
  const read = Kept.safeParse(readJson(file));
  return read.success ? { kept: read.data, lost: false } : { kept: NOTHING_KEPT, lost: true };
}
