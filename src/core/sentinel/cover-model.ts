import { LateSchema } from './late.js';
import { z } from 'zod';
import { RunsWith } from '../../shared/factory.js';
import type { MetricMeta } from './metric-files.js';
import type { MetricLine } from './metrics.js';
import { isZone } from './clock.js';
import { type Mind, type ModelChoice, type Moment as MomentOf, type RunBy, type RunSummary, type RunTrigger, type Sentinel, THOUGHT_DID, type Thought as ThoughtOf } from './model.js';
import { SavedSentinelSchema } from './schema.js';

/**
 * What a computer and the factory that covers for it tell each other (BLG-1810, cover.ts). The
 * computer speaks (`sentinel.coverSay`): that it is here or goes, and which sentinels it keeps, each
 * with a stamp; the factory answers which copies it wants, and what happened while the computer was
 * off: at once the few facts the clock needs (the last slot, what an event trigger saw last), then
 * the runs, taken in one package. The factory keeps a run until the computer says it has it, so a
 * lost answer costs nothing and asking twice gives the same. Browser-safe: zod only.
 */

export const COVER_ITEMS_MAX = 100;
/** Runs taken in one package. */
export const COVER_RUNS_MAX = 40;
/** Runs and other things a computer says it has now, in one message; the rest go with the next. */
export const COVER_ACK_MAX = 500;
/** What a run, or a thought, may have said to its owner. */
export const COVER_SAID_MAX = 20;
/** Lines of a kept number that go along, for an agent that reads them. */
export const COVER_LINES = 12;

const id = z.string().min(1).max(80);
const stamp = z.string().min(1).max(64);
const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** A computer of yours: its device id. */
const ComputerId = z.string().regex(/^[0-9a-f]{8,64}$/);
const ProjectRef = z.object({ name: z.string().min(1).max(200), origin: z.string().max(500).optional() });
const Choice = z.object({ runtime: z.string().max(60).optional(), model: z.string().max(100).optional(), effort: z.string().max(20).optional(), runsWith: RunsWith.optional() });
export const Line = z.object({ at: z.number(), runId: z.string().max(80) }).passthrough();
export const Moment = z.object({ id, why: z.string().max(400), setAt: z.number(), at: z.number().optional(), when: z.object({ metric: z.string().max(80), is: z.enum(['above', 'below']), value: z.number() }).optional(), own: z.literal(true).optional().catch(undefined) });
export const Thought = z.object({ id, at: z.number(), about: z.string().max(400), words: z.string().max(2000), did: z.enum(THOUGHT_DID), looked: z.array(z.string().max(400)).max(40).optional().catch(undefined), ms: z.number().optional().catch(undefined), own: z.literal(true).optional().catch(undefined) });
const Numbers = z.object({ name: z.string().min(1).max(200), meta: z.unknown().optional(), lines: z.array(Line).max(20_000) });

/** A file of a whale's own folder. */
const WhaleFileIn = z.object({ name: z.string().min(1).max(300), at: Ts, data: z.string() });
export type CoverFile = Readonly<z.infer<typeof WhaleFileIn>>;
/** What a whale works with (`work/` in its folder) goes along up to this many bytes. */
export const COVER_FILES_MAX = 2 * 1024 * 1024;

/** A standby copy: the sentinel, and what its next run needs. Variables by name only. */
export const CoverItem = z.object({
  sentinel: SavedSentinelSchema,
  stamp,
  project: ProjectRef.optional(),
  slot: Ts.optional(),
  cursor: z.unknown().optional(),
  needs: z.array(z.string().max(100)).max(200),
  pick: Choice,
  /** The time zone of its computer: its 9:00 is that one's. */
  tz: z.string().max(80).refine(isZone, 'Not a time zone'),
  /** The runs it had there in the day that began then (it has a limit of runs per day). */
  ran: z.object({ since: Ts, n: z.number().int().min(0).max(100_000) }).optional(),
  numbers: z.array(Numbers).max(200).optional(),
  /** What is on its mind: its moments ahead, and its last thoughts (how often it may think counts them). */
  mind: z.object({ moments: z.array(Moment).max(20), thoughts: z.array(Thought).max(40) }).optional(),
  /** Since when a question of its waits for you here: it brings no second one. */
  asks: Ts.optional(),
  /** Its scripts, notes and data. An older factory leaves them out, and the runs that need them to the computer. */
  files: z.array(WhaleFileIn).max(500).optional(),
});

export const CoverSay = z.object({
  v: z.literal(1),
  computer: z.object({ id: ComputerId, name: z.string().min(1).max(80) }),
  /** `leaves`: it quits, shuts down or goes to sleep, and gives its sentinels up until it says `here` again. */
  state: z.enum(['here', 'leaves']),
  /** Just awake: when it falls silent now, it went (cover.ts COVER_BRIEF_MS). */
  leased: z.boolean().optional(),
  /** Every sentinel the factory may cover, with its stamp; one that isn't named any more is deleted there. */
  items: z.array(z.tuple([id, stamp])).max(COVER_ITEMS_MAX),
  /** The copies it asked for. */
  put: z.array(CoverItem).max(COVER_ITEMS_MAX).optional(),
  /** Runs this computer has now: the factory lets go of them. */
  took: z.array(id).max(COVER_ACK_MAX).optional(),
  /** What was left for this computer, and what it thought there, by their ids: this computer has it now. */
  tookLeft: z.array(id).max(COVER_ACK_MAX).optional(),
});

/** What a run said while it went, or a thought came with: its own chat shows it when it is back. */
const thought = z.string().max(2000).optional();
const Said = z.union([z.object({ at: z.number(), tell: z.string().max(8000), thought }), z.object({ at: z.number(), ask: z.string().max(1000), choices: z.array(z.string().max(200)).max(10), thought })]);

/** Something that didn't run there for lack of something: this computer does it. */
export const Left = z.object({ id, by: z.string().max(100), why: z.string().max(400), at: z.number(), trigger: z.object({ kind: z.string(), summary: z.string() }).passthrough() });
const Back = z.object({
  id,
  /** The last slot that ran there. */
  slot: Ts.optional(),
  /** What its event trigger saw last there, when it watched. */
  cursor: z.unknown().optional(),
  runs: z.array(id).max(1000),
  /** A run of it still goes there. */
  going: z.boolean(),
  left: z.array(Left).max(20),
  /** Why it isn't tried there for now. */
  waits: z.string().max(400).optional(),
  /** It thought there: the moments that came or were dropped, the new ones, its thoughts, and what it said without a run. */
  mind: z.object({ id, gone: z.array(id).max(100), moments: z.array(Moment).max(20), thoughts: z.array(Thought).max(40), said: z.array(Said).max(40) }).optional(),
});
const Heard = z.object({ v: z.literal(1), /** Why it doesn't cover for this computer now. */ why: z.string().max(400).optional(), want: z.array(id).max(COVER_ITEMS_MAX), back: z.array(z.unknown()).max(500) });

/** What the factory answered, each sentinel read by itself: one that doesn't read is left out, and the others come home. */
export function heardIn(raw: unknown): CoverHeardOf {
  const { back, ...rest } = Heard.parse(raw);
  return { ...rest, back: back.flatMap((b) => { const one = Back.safeParse(b); return one.success ? [one.data as unknown as CoverBack] : []; }) } as CoverHeardOf;
}

const cut = (max: number) => z.string().transform((s) => s.slice(0, max));
/**
 * A run as it comes home: only what means the same on both computers. A conversation, a worktree, a
 * project's id, a path or a task of the factory's could be another one's here, so none is taken.
 */
const RunHome = z.object({
  id: z.string().regex(/^run_[a-z0-9_]{1,76}$/),
  sentinelId: id,
  by: z.string().max(100),
  trigger: z.object({ kind: z.string().max(40), summary: cut(2000), slot: Ts.optional(), thought: cut(2000).optional(), retryOf: z.string().max(80).optional(), late: LateSchema.optional().catch(undefined) }),
  state: z.enum(['needs-you', 'done', 'skipped', 'failed', 'stopped']),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  headline: cut(2000).catch(''),
  steps: z
    .array(z.object({ id: z.string().max(80), state: z.enum(['waiting', 'running', 'done', 'failed', 'skipped']), startedAt: z.number().optional(), endedAt: z.number().optional(), why: cut(4000).optional(), ranWith: cut(200).optional(), looked: z.array(cut(160)).max(40).optional().catch(undefined), tried: z.array(z.object({ label: cut(200), why: cut(400) })).max(10).optional() }))
    .max(40),
  pr: z.object({ number: z.number().int().positive(), url: z.string().max(500).regex(/^(?:https:\/\/\S+)?$/), label: cut(80).optional(), on: cut(40).optional() }).optional().catch(undefined),
  prHead: z.string().max(80).optional().catch(undefined),
  waitingSince: z.number().optional(),
  why: cut(4000).optional(),
  chain: z.array(id).max(64).optional().catch(undefined),
  putAway: z.literal(true).optional().catch(undefined),
});
const RunIn = z.object({ run: RunHome, files: z.record(z.string(), z.string()), documents: z.record(z.string(), z.string()), without: z.array(cut(200)).max(200).catch([]), said: z.array(z.unknown()).catch([]) });
const Package = z.object({ v: z.literal(1), has: z.array(id).max(COVER_RUNS_MAX), runs: z.array(z.unknown()).max(COVER_RUNS_MAX), numbers: z.array(z.unknown()).max(COVER_ITEMS_MAX).catch([]), files: z.array(z.unknown()).max(COVER_ITEMS_MAX).catch([]) });

/** What came in a package, each run and number read by itself. */
export function packageIn(raw: unknown): CoverPackageOf {
  const { has, runs, numbers, files } = Package.parse(raw);
  const each = <T,>(list: readonly unknown[], one: z.ZodType): T[] => list.flatMap((x) => { const r = one.safeParse(x); return r.success ? [r.data as T] : []; });
  return {
    v: 1,
    has,
    runs: each<z.infer<typeof RunIn>>(runs, RunIn).map((r) => ({ ...r, run: { ...r.run, tasks: [] } as unknown as RunSummary, said: each<CoverSaid>(r.said, Said).slice(-COVER_SAID_MAX) })),
    numbers: each(numbers, z.object({ id, numbers: z.array(Numbers).max(200) })),
    files: each(files, z.object({ id, files: z.array(WhaleFileIn).max(500) })),
  };
}

export interface CoverNumbers {
  readonly name: string;
  readonly meta?: MetricMeta;
  readonly lines: readonly MetricLine[];
}
export interface CoverItemOf {
  readonly sentinel: Sentinel;
  readonly stamp: string;
  readonly project?: { readonly name: string; readonly origin?: string };
  readonly slot?: number;
  readonly cursor?: unknown;
  readonly needs: readonly string[];
  readonly pick: ModelChoice;
  readonly tz: string;
  readonly ran?: { readonly since: number; readonly n: number };
  readonly numbers?: readonly CoverNumbers[];
  readonly mind?: Mind;
  readonly asks?: number;
  readonly files?: readonly CoverFile[];
}
export interface CoverSayOf {
  readonly v: 1;
  readonly computer: { readonly id: string; readonly name: string };
  readonly state: 'here' | 'leaves';
  readonly leased?: boolean;
  readonly items: ReadonlyArray<readonly [string, string]>;
  readonly put?: readonly CoverItemOf[];
  readonly took?: readonly string[];
  readonly tookLeft?: readonly string[];
}
export interface CoverLeft {
  readonly id: string;
  readonly by: RunBy;
  readonly why: string;
  readonly at: number;
  readonly trigger: RunTrigger;
}
export interface CoverBack {
  readonly id: string;
  readonly slot?: number;
  readonly cursor?: unknown;
  readonly runs: readonly string[];
  readonly going: boolean;
  readonly left: readonly CoverLeft[];
  readonly waits?: string;
  readonly mind?: CoverMind;
}
/** What its mind did there, against what it was given. */
export interface CoverMind {
  readonly id: string;
  readonly gone: readonly string[];
  readonly moments: readonly MomentOf[];
  readonly thoughts: readonly ThoughtOf[];
  readonly said: readonly CoverSaid[];
}
export interface CoverHeardOf {
  readonly v: 1;
  readonly why?: string;
  readonly want: readonly string[];
  readonly back: readonly CoverBack[];
}
export type CoverSaid = { readonly at: number; readonly tell: string; readonly thought?: string } | { readonly at: number; readonly ask: string; readonly choices: readonly string[]; readonly thought?: string };
export interface CoverRun {
  readonly run: RunSummary;
  /** Its report, its steps' outputs and its trigger, whole. */
  readonly files: Readonly<Record<string, string>>;
  /** Its documents, in base64. */
  readonly documents: Readonly<Record<string, string>>;
  /** Documents that were too big to go along, by name. */
  readonly without: readonly string[];
  readonly said: readonly CoverSaid[];
}
export interface CoverPackageOf {
  readonly v: 1;
  /** The runs in it, by id: one that isn't among `runs` didn't read. */
  readonly has: readonly string[];
  readonly runs: readonly CoverRun[];
  readonly numbers: ReadonlyArray<{ readonly id: string; readonly numbers: readonly CoverNumbers[] }>;
  /** What they made or changed in their folders. */
  readonly files?: ReadonlyArray<{ readonly id: string; readonly files: readonly CoverFile[] }>;
}
