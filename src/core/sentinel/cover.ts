import { YOUR_COMPUTER } from '../../shared/assistant.js';
import type { FactoryView } from '../../shared/factory.js';
import type { OutsideApp } from '../../shared/outside.js';
import type { CoverMind } from './cover-model.js';
import { choicesOf, withPick } from './fallback.js';
import { THOUGHTS_KEPT, withMoment } from './mind.js';
import { type Access, type Mind, type ModelChoice, type Run, type RunSummary, type Sentinel, type Step, stepAgent } from './model.js';

/**
 * A factory covers for your computer (BLG-1810, docs/factory.md): while the computer is off, your
 * sentinels go on there, on your own sign-in, and what they did comes back as if the computer had
 * done it. This file is the rules, pure and browser-safe: which sentinels may go, when the factory
 * takes over, which side runs a slot, and which failures only say that something isn't there.
 *
 * Never twice. A sentinel that only looks may run on both sides when they can't hear each other: the
 * merge keeps one run per slot. One that changes something (Work, Ship) goes over only when the
 * computer gave it up itself (it was quit, shut down or put to sleep), and comes back only once the
 * factory has said so: at most one side has it, whatever the network does.
 */

/** How often the computer says it is here. */
export const COVER_SAY_MS = 60_000;
/** Silent this long, a computer counts as off (three words missed; under clock.ts LATE_MS, so the slot it took with it isn't late yet). */
export const COVER_GRACE_MS = 3 * 60_000;
/** It said it goes: long enough for a restart, or an update, to be over. */
export const COVER_LEFT_GRACE_MS = 60_000;
/** After a start or a wake, sentinels the factory may have run wait at most this long to hear from it. */
export const COVER_HOLD_MS = 90_000;
/** A computer that wakes says nothing for a moment: its network comes up first, and a Mac wakes for less than this in its sleep. */
export const COVER_WAKE_MS = 30_000;
/**
 * Just awake, it may go back to sleep without a word (a Mac does so all night). For this long it is only
 * here on a lease: silent after that, it counts as gone, and what changes something runs here only
 * while the factory heard it within COVER_LEASE_MS, well before the factory takes over.
 */
export const COVER_BRIEF_MS = 5 * 60_000;
export const COVER_LEASE_MS = 2 * 60_000;
/** A computer of yours silent this long no longer keeps the others' sentinels from being covered. */
export const COVER_FORGOTTEN_MS = 7 * 24 * 60 * 60_000;
/** A factory stops covering for computers it hasn't heard from in this long, and deletes the copies. */
export const COVER_KEEP_MS = 30 * 24 * 60 * 60_000;
/** So long after a computer gave its sentinels up, the factory has surely let go of them, whatever the two clocks say. */
export const COVER_OVER_MS = COVER_KEEP_MS + 60 * 60_000;
/** The clocks of two computers may differ by this much. */
export const COVER_SKEW_MS = 5 * 60_000;
/** Left this many times in a row for lack of something, one isn't tried there again until it or the factory changed. */
export const COVER_TRIES = 2;

/** How the cover stands, as the screens show it. */
export interface CoverView {
  /** The factory's name and id. */
  readonly factory: string;
  readonly id: string;
  /** `covering`: a run of yours still goes there, or what it did is on its way here. `ending`: it is off, and that factory hasn't said yet what it did (`ending`). */
  readonly state: 'ready' | 'covering' | 'cant' | 'ending';
  readonly since?: number;
  /** Why it can't, in words. */
  readonly why?: string;
  /** A factory that covered before may still have some: they wait here until it has answered, in words. */
  readonly ending?: string;
  /** The sentinels that are on and wait for this computer when it is off, and why. */
  readonly waits?: ReadonlyArray<{ readonly id: string; readonly why: string }>;
  /** None: no whale of yours is anywhere outside Beluga. */
  readonly talk?: TalkView;
  /** It comes first for some, but runs a Beluga that only takes over once your computers are off. */
  readonly older?: true;
}

/** Whether that factory posts and answers for your whales while your computers are off (factory/talk-home.ts). */
export interface TalkView {
  readonly on: boolean;
  /** The apps it is for: where a whale of yours is let, or reports to. */
  readonly apps: readonly OutsideApp[];
  /** GitHub waits for your computer: you aren't signed in to it there yourself. */
  readonly github?: 'sign-in';
  /** Why it doesn't, though it is on, in words. */
  readonly why?: string;
  /** Turned off, and the factory hasn't said yet that the keys are gone. */
  readonly ending?: true;
}

/** Why this factory can't cover for you, in words; undefined: it can. */
export function cantCover(f: Pick<FactoryView, 'name' | 'sentinels'>): string | undefined {
  return f.sentinels ? undefined : `${f.name} runs an older Beluga: an admin updates it first`;
}

/**
 * The factory that covers without being asked to: the only one you run yourself. What goes there is
 * then on a computer of yours. A team's factory, where another admin could read it, waits for your pick.
 */
export function ownFactory(all: ReadonlyArray<Pick<FactoryView, 'id' | 'name' | 'you' | 'members' | 'sentinels' | 'online'>>): string | undefined {
  const mine = all.filter((f) => f.you.role === 'admin' && !f.members.some((m) => m.role === 'admin' && m.peerId !== f.you.peerId));
  return mine.length === 1 && mine[0]!.online && !cantCover(mine[0]!) ? mine[0]!.id : undefined;
}

/** The agents a member can have a sign-in of their own for on a factory. */
export const COVER_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex']);

// ---------------------------------------------------------------- which may go

export interface CoverContext {
  readonly items: readonly Sentinel[];
  /** What its steps with no agent of their own run with here. */
  readonly pick: (s: Sentinel) => ModelChoice;
  /** A Plastic project here (by id): its merges go through this computer. */
  readonly plastic?: (projectId: string | undefined) => boolean;
  /** Why the factory can't do its work, though a run of it would start there: a tool it uses isn't signed in there (needs.ts). */
  readonly missing?: (s: Sentinel) => string | undefined;
  /** It runs on one place alone, and that isn't the factory (shared/whale-places.ts). */
  readonly elsewhereOnly?: (s: Sentinel) => string | undefined;
  /** Another computer of yours runs it too, and doesn't tell the factory when it is on (an older Beluga, or it isn't in that factory). */
  readonly elsewhere?: (id: string) => boolean;
  /** What this computer lacks for one, in words (can-run-here.ts): another of yours runs it, and tells the factory of it. */
  readonly lacks?: (id: string) => string | undefined;
}

export const LOCAL_FILE: ReadonlySet<string> = new Set(['file', 'folder', 'sqlite']);
/** A folder of this computer, written out. */
export const HOME_PATH = /(?:^|[\s"'`=(:])~\/|\$HOME\b|\$\{HOME\}|\/Users\/|\/home\/[\w.-]+\/|\b[A-Za-z]:\\/;
/** Something that runs on this computer. */
export const LOCAL_HOST = /\b(?:https?|postgres(?:ql)?|wss?):\/\/(?:[^/\s@]*@)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[\w-]+\.local)\b/i;
/** Beluga's own data in a template, or its tools by name: the tasks, plans and chats are this computer's. */
export const BELUGA_OWN = /\{\{\s*(?:tasks|worktrees|plans)\s*\}\}|\b(?:task|thread|plan|chat|board)_[a-z]+\b/i;

/** Whether it does something on its own (Run Now and other sentinels aside): it has a trigger, or it thinks. */
const startsItself = (s: Sentinel): boolean => s.trigger.kind !== 'manual' || (s.bot?.thinks ?? 'off') !== 'off';

/**
 * Why a sentinel that is on can't go to the factory while this computer is off, in a sentence that
 * ends without a full stop; undefined: it can. It looks at the sentinel alone (whyWaits adds the ones
 * it works with).
 */
export function whyStays(s: Sentinel, ctx: Omit<CoverContext, 'items'>): string | undefined {
  const mine = YOUR_COMPUTER;
  switch (s.trigger.kind) {
    case 'computer':
      return `It listens to ${mine}`;
    case 'webhook':
      return `Its address is on ${mine}`;
    case 'beluga':
      return `It watches what happens in Beluga on ${mine}`;
    case 'uptime':
      if (LOCAL_HOST.test(s.trigger.url)) return `It watches something that runs on ${mine}`;
      break;
    case 'github':
      if (s.trigger.what === 'mentioned') return `It looks for your name on GitHub, as you are signed in on ${mine}`;
      break;
    default:
  }
  if (s.askedBy || s.from || s.team || s.friend) return 'It is not one of your own here';
  const lacks = ctx.lacks?.(s.id);
  if (lacks) return `Another computer of yours runs it: ${lacks} isn’t on this one`;
  if (ctx.elsewhere?.(s.id)) return 'Another computer of yours runs it too, and can’t tell the factory when it is on';
  const only = ctx.elsewhereOnly?.(s);
  if (only) return only;
  for (const st of s.steps) {
    const why = whyStepStays(s, st, ctx, mine);
    if (why) return why;
  }
  return ctx.missing?.(s);
}

function whyStepStays(s: Sentinel, st: Step, ctx: Omit<CoverContext, 'items'>, mine: string): string | undefined {
  if (st.kind === 'chat') return 'It writes in a chat of yours';
  if (st.kind === 'message' || st.kind === 'friend') return `It writes to people as you, from ${mine}`;
  if (st.kind === 'merge' && ctx.plastic?.(s.projectId)) return `It merges through Plastic on ${mine}`;
  if (st.kind === 'measure' && st.source && LOCAL_FILE.has(st.source.kind)) return `It reads files on ${mine}`;
  const text = JSON.stringify(st).replace(/\\n/g, ' ');
  if (st.kind === 'claude' && BELUGA_OWN.test(st.prompt)) return `It works with your tasks and chats on ${mine}`;
  if (HOME_PATH.test(text)) return `It uses files on ${mine}`;
  if (LOCAL_HOST.test(text)) return `It uses something that runs on ${mine}`;
  if (st.kind === 'claude' && !coverChoices(st, ctx.pick(s)).length) return `Its model runs on ${mine}`;
  return undefined;
}

/** A step's models that a member's own sign-in on a factory can run, in the order they are tried. */
export function coverChoices(st: Extract<Step, { kind: 'claude' }>, pick: ModelChoice | undefined): ModelChoice[] {
  return choicesOf(withPick(st, pick)).filter((c) => COVER_AGENTS.has(coverAgent(c)));
}

/** The agent of a choice: the one it names, else Claude. */
export const coverAgent = (c: ModelChoice): string => (c.runsWith?.kind === 'mine' ? c.runsWith.agent : c.runsWith ? 'another' : (stepAgent(c)?.runtime ?? 'claude'));

/** The sentinels that go to the factory, and the ones that are on and wait for this computer, each with why. */
export function whatIsCovered(ctx: CoverContext): { readonly goes: readonly Sentinel[]; readonly waits: ReadonlyArray<{ readonly id: string; readonly why: string }> } {
  const on = ctx.items.filter((s) => !s.paused && !s.away && !s.from && s.steps.length > 0);
  const why = new Map(on.flatMap((s) => {
    const stays = whyStays(s, ctx);
    return stays ? [[s.id, stays] as const] : [];
  }));
  const find = (ref: string): Sentinel | undefined => ctx.items.find((x) => x.id === ref) ?? ctx.items.find((x) => x.name.toLowerCase() === ref.trim().toLowerCase());
  // One that starts another, or that follows one, goes only with it.
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of on) {
      if (why.has(s.id)) continue;
      const bound = [...(s.trigger.kind === 'after' ? [{ id: s.trigger.sentinelId, how: 'It runs after' }] : []), ...s.steps.flatMap((st) => (st.kind === 'trigger' ? [{ id: st.sentinelId, how: 'It starts' }] : []))]
        .map(({ id, how }) => ({ how, to: find(id) }))
        .find(({ to }) => !to || to.paused || why.has(to.id));
      if (!bound) continue;
      why.set(s.id, bound.to ? `${bound.how} “${bound.to.name}”, which ${bound.to.paused ? 'is paused' : `waits for ${YOUR_COMPUTER}`}` : 'It works with a whale that is gone');
      grew = true;
    }
  }
  const named = new Set(on.filter((s) => !why.has(s.id)).flatMap((s) => s.steps.flatMap((st) => (st.kind === 'trigger' ? [find(st.sentinelId)?.id] : []))));
  return {
    // One you only ever run yourself goes along when another starts it.
    goes: on.filter((s) => !why.has(s.id) && (startsItself(s) || named.has(s.id))),
    waits: on.flatMap((s) => (why.has(s.id) && startsItself(s) ? [{ id: s.id, why: why.get(s.id)! }] : [])),
  };
}

// ---------------------------------------------------------------- when the factory has them

/** One computer of yours that keeps a sentinel, as the factory last heard it. */
export interface Keeper {
  readonly seen: number;
  /** When it said it goes (it quit, shut down or went to sleep); none: it said nothing. */
  readonly left?: number;
  /** It is here on a lease (COVER_BRIEF_MS): its silence is a goodbye. */
  readonly leased?: boolean;
}

/**
 * Whether the factory runs a standby copy now. `up`: since when the factory itself is up; a silence
 * from before that says nothing about the computer. Only looking: once every computer that keeps it
 * said it goes or fell silent. Changing something: only once every one of them said it goes, since
 * silence can be a broken network with the computer still at work.
 */
export function coversNow(access: Access, keepers: readonly Keeper[], now: number, up: number): boolean {
  const last = (k: Keeper): number => Math.max(k.seen, k.left ?? 0);
  if (!keepers.length || keepers.every((k) => now - last(k) > COVER_KEEP_MS)) return false;
  const silent = (k: Keeper): boolean => now - Math.max(k.seen, up) >= COVER_GRACE_MS;
  const gone = (k: Keeper): boolean => (k.left !== undefined ? now - k.left >= COVER_LEFT_GRACE_MS : k.leased === true && silent(k));
  if (access === 'look') return keepers.every((k) => gone(k) || (k.left === undefined && silent(k)));
  const count = keepers.filter((k) => k.left !== undefined || now - Math.max(k.seen, up) < COVER_FORGOTTEN_MS);
  return count.length > 0 && count.every(gone);
}

/** What the computer knows when a covered sentinel is due. */
export interface HoldInput {
  readonly access: Access;
  /** It heard from the factory since it started or woke. */
  readonly heard: boolean;
  /** It gave its sentinels to the factory when it last went. */
  readonly gave: boolean;
  /** A run of it still goes there. */
  readonly going: boolean;
  /** It is here on a lease that ran out: the factory may have taken over. */
  readonly lapsed: boolean;
  /** Until when what only looks waits for that word. */
  readonly until: number;
  readonly now: number;
}

/** Whether a covered sentinel waits here: the factory may have it, or have run what is due. */
export function waitsHere(h: HoldInput): boolean {
  if (h.going) return true;
  if (h.lapsed && h.access !== 'look') return true;
  if (h.heard) return false;
  return h.gave && h.access !== 'look' ? true : h.now < h.until;
}

// ---------------------------------------------------------------- one run per slot

/** Two runs of one sentinel are the same work: the same slot of its schedule, or the same event at about the same time. */
const SAME_EVENT_MS = 30 * 60_000;
export function sameWork(a: Pick<RunSummary, 'by' | 'trigger' | 'startedAt'>, b: Pick<RunSummary, 'by' | 'trigger' | 'startedAt'>): boolean {
  if (a.by !== b.by) return false;
  if (a.by === 'schedule') return a.trigger.slot !== undefined && a.trigger.slot === b.trigger.slot;
  return a.by === 'event' && a.trigger.kind === b.trigger.kind && a.trigger.summary === b.trigger.summary && Math.abs(a.startedAt - b.startedAt) < SAME_EVENT_MS;
}

// ---------------------------------------------------------------- what it thought

/** What a copy's mind did there, against what it was given; none: nothing. */
export function mindMoved(given: Mind, now: Mind): Pick<CoverMind, 'gone' | 'moments' | 'thoughts'> | undefined {
  const had = new Map(given.moments.map((m) => [m.id, m]));
  const known = new Set(given.thoughts.map((t) => t.id));
  const gone = given.moments.filter((m) => !now.moments.some((x) => x.id === m.id)).map((m) => m.id);
  const moments = now.moments.filter((m) => had.get(m.id)?.at !== m.at || !had.has(m.id));
  const thoughts = now.thoughts.filter((t) => !known.has(t.id));
  return gone.length || moments.length || thoughts.length ? { gone, moments, thoughts } : undefined;
}

/** The mind here with what it did there: a moment that came there is gone here, and the thoughts are in time order. */
export function mindWith(here: Mind, there: Pick<CoverMind, 'gone' | 'moments' | 'thoughts'>): Mind {
  const gone = new Set([...there.gone, ...there.moments.map((m) => m.id)]);
  const kept: Mind = { ...here, moments: here.moments.filter((m) => !gone.has(m.id)) };
  const known = new Set(here.thoughts.map((t) => t.id));
  const thoughts = [...here.thoughts, ...there.thoughts.filter((t) => !known.has(t.id))].sort((a, b) => a.at - b.at).slice(-THOUGHTS_KEPT);
  return { ...there.moments.reduce(withMoment, kept), thoughts };
}

// ---------------------------------------------------------------- what isn't there

/** What a step does to the world outside: done once there, it isn't done again here. */
const reachedOut = (st: Step): boolean => (st.kind === 'http' && st.method !== 'GET') || st.kind === 'pr' || st.kind === 'merge' || st.kind === 'trigger';

/** Whether a run did something outside already. */
export const didOutside = (s: Pick<Sentinel, 'steps'>, run: Pick<Run, 'steps'>): boolean => run.steps.some((x) => x.state === 'done' && s.steps.some((st) => st.id === x.id && reachedOut(st)));

/** A project, a variable, a command, a file, a module or a sign-in that this computer has and the factory doesn't. */
const MISSING: readonly RegExp[] = [
  /^the project .+ isn[’']t on /,
  /\$[A-Za-z_][A-Za-z0-9_]*(?:, \$[A-Za-z_][A-Za-z0-9_]*)* (?:isn[’']t|aren[’']t) set/,
  /\b(?:variable|environment variable) [\w$]+ (?:is not|isn[’']t) set|\b[A-Z][A-Z0-9_]{2,}: (?:unbound variable|parameter not set)/i,
  /^exit 127\b/,
  // The project's database is named by a variable (views/database-url.ts).
  /No database found: set /,
  /command not found|is not recognized as an internal|\bspawn \S+ ENOENT/i,
  /no such file or directory|\bENOENT\b|cannot find the (?:file|path) specified/i,
  /cannot find module|ModuleNotFoundError|no module named|ERR_MODULE_NOT_FOUND/i,
  /gh auth login|not logged in(?:to)?|please (?:log|sign) in|you (?:are|[’']re) not signed in/i,
  /could not read (?:Username|Password) for|Permission denied \(publickey|terminal prompts disabled/i,
];

/** Words a model's entry has when nobody is signed in to it there. At its limit, or down, it is a failure like any other. */
const NOT_SIGNED_IN = /not signed in|no \w+ sign-in on|sign in (?:there|again)|runs on your computer only|was removed/i;
const NO_MODEL_START = /^No model could run it/;

/**
 * Why a run that failed on the factory is left for your computer (it lacked something there), or
 * undefined when it is a real failure, told as one. A run that already did something outside (a pull
 * request, a post) before it failed is never left: here it would do it a second time.
 */
export function missingThere(s: Pick<Sentinel, 'steps'>, run: Pick<Run, 'state' | 'why' | 'steps'>): string | undefined {
  if (run.state !== 'failed') return undefined;
  if (didOutside(s, run)) return undefined;
  const failed = run.steps.find((x) => x.state === 'failed');
  if (failed?.tried?.length && NO_MODEL_START.test(run.why ?? '')) return failed.tried.every((t) => NOT_SIGNED_IN.test(t.why)) ? failed.tried[0]!.why : undefined;
  const words = [failed?.why, run.why].filter((w): w is string => Boolean(w));
  return words.find((w) => MISSING.some((re) => re.test(w)));
}
