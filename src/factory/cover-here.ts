import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { FILES_DIR } from '../core/sentinel/columns.js';
import type { CoverEngine, CoverPort, LeftThere } from '../core/sentinel/cover-port.js';
import { COVER_ITEMS_MAX, COVER_RUNS_MAX, COVER_SAID_MAX, type CoverBack, type CoverFile, type CoverHeardOf, type CoverItemOf, type CoverLeft, type CoverPackageOf, type CoverRun, type CoverSaid, type CoverSayOf } from '../core/sentinel/cover-model.js';
import { COVER_KEEP_MS, COVER_TRIES, coverAgent, coverChoices, coversNow, mindMoved, whyStays } from '../core/sentinel/cover.js';
import { botOf } from '../core/sentinel/bot.js';
import { EMPTY_MIND, mindIn } from '../core/sentinel/mind.js';
import { thoughtFields } from '../core/sentinel/minds.js';
import { type Mind, type ModelChoice, type RunSummary, type Sentinel, capPayload, isLive } from '../core/sentinel/model.js';
import type { Sentinels, SentinelsDeps } from '../core/sentinel/sentinels.js';
import { MoveTransfers } from '../core/move-transfer.js';
import { canonical, readJson, writeJson } from '../net/mesh/files.js';
import type { CoverTalk } from '../core/sentinel/cover-talk.js';
import { memberOf } from './sentinel-rule.js';
import type { TalkHere, TalkHereDeps } from './talk-here.js';

/**
 * The factory's side of covering for its members' computers (BLG-1810, core/sentinel/cover.ts): a
 * standby copy of each sentinel a member's computer keeps with it, run on that member's own sign-in
 * while none of their computers that keep it is on. The copies live in a Sentinels of their own (its
 * files in ~/.beluga/factory/cover, its state in no screen's), so no list, page, count or admin here
 * ever shows one. What they did is kept until the computer says it has it.
 */

const Copy = z.object({
  owner: z.string(),
  name: z.string(),
  /** What it does and with what: a change gives it a fresh try. */
  does: z.string(),
  needs: z.array(z.string()),
  pick: z.object({ runtime: z.string().optional(), model: z.string().optional(), effort: z.string().optional() }).passthrough(),
  /** Its last slot, there or here. */
  slot: z.number().optional(),
  /** What its trigger had seen when it came (as JSON). */
  cursor: z.string().optional(),
  /** The computers that keep it: when each was heard last, whether it said it goes, the copy it gave and the one it has now. */
  keepers: z.record(z.string(), z.object({ seen: z.number(), left: z.number().optional(), leased: z.boolean().optional(), stamp: z.string().optional(), has: z.string() })),
  left: z.array(z.object({ id: z.string(), by: z.string(), why: z.string(), at: z.number(), trigger: z.object({ kind: z.string(), summary: z.string() }).passthrough() })),
  tz: z.string().optional(),
  ran: z.object({ since: z.number(), n: z.number() }).optional(),
  tries: z.number(),
  /** Not tried any more while this is what the factory has (deps.has). */
  stuck: z.object({ has: z.string(), why: z.string() }).optional(),
  /** What its runs said to its owner, by run. */
  said: z.record(z.string(), z.array(z.unknown())),
  /** Its mind as it came, as it is now, and what its thoughts said. */
  given: z.unknown(),
  /** Its files as they came, by name: what differs was changed here. */
  files: z.record(z.string(), z.string()).optional(),
  mind: z.unknown(),
  thought: z.array(z.unknown()),
});
const BookFile = z.object({ copies: z.record(z.string(), z.unknown()).catch({}) });

type Keepers = Readonly<Record<string, { readonly seen: number; readonly left?: number | undefined; readonly leased?: boolean | undefined; readonly stamp?: string | undefined; readonly has: string }>>;
interface CopyOf {
  readonly owner: string;
  readonly name: string;
  readonly does: string;
  readonly needs: readonly string[];
  readonly pick: ModelChoice;
  readonly slot?: number | undefined;
  readonly cursor?: string | undefined;
  readonly keepers: Keepers;
  readonly left: readonly CoverLeft[];
  readonly tz?: string | undefined;
  readonly ran?: { readonly since: number; readonly n: number } | undefined;
  readonly tries: number;
  readonly stuck?: { readonly has: string; readonly why: string } | undefined;
  readonly said: Readonly<Record<string, readonly CoverSaid[]>>;
  readonly given: Mind;
  readonly files?: Readonly<Record<string, string>> | undefined;
  readonly mind: Mind;
  readonly thought: readonly CoverSaid[];
}

const TICK_MS = 30_000;
/** What was left for the computer, kept at most per sentinel. */
const LEFT_KEPT = 5;
/** What a package holds of runs' files, about. */
const PACKAGE_MAX = 24 * 1024 * 1024;
/** As Sentinels makes them: an id that can't be another thing's here. */
const SENTINEL_ID = /^sn_[a-z0-9_]+$/;
/** What Sentinels says of a run Beluga was closed under. */
const CLOSED = /^Beluga closed (?:while it ran|before it started)/;

export interface CoverHereDeps {
  /** Where the copies' book is; null: in memory (tests). */
  readonly file: string | null;
  /** The Sentinels the copies live in, made with these hooks. */
  readonly engine: (hooks: Pick<SentinelsDeps, 'held' | 'covers'>) => Sentinels;
  /** Still a member, let in now. */
  readonly member: (peer: string) => boolean;
  /** The agents this member is signed in to here themselves, never the factory's own. */
  readonly agents: (peer: string) => readonly string[];
  /** What decides whether a run finds here what it needs, in a few characters: it differs once something was added or removed. */
  readonly has: (s: Sentinel) => string;
  readonly place: () => string;
  /** How much of this member's own five-hour window with that agent is used, in percent (none: unknown). */
  readonly planUsed: (peer: string, agent: string) => number | undefined;
  readonly now?: () => number;
  /** 0: only when asked (the tests). */
  readonly tickMs?: number;
  /** What a package holds (tests: little). */
  readonly packageMax?: number;
  /** Posts and answers for the copies where their owners let them (talk-here.ts); none: it says nothing outside. */
  readonly talk?: (parts: CoverTalkParts) => TalkHere;
}

/** What only the copies know, for talking. */
export type CoverTalkParts = Pick<TalkHereDeps, 'now' | 'up' | 'port' | 'copies' | 'runs' | 'member' | 'signedIn' | 'planUsed' | 'tz' | 'tell'>;

export class CoverHere {
  readonly engine: Sentinels;
  private readonly port: CoverPort;
  private copies: Readonly<Record<string, CopyOf>>;
  /** What a copy lacks here, looked at on each tick. */
  private lacking = new Map<string, string>();
  private live = '';
  private saved = '';
  private readonly up: number;
  private readonly transfers: MoveTransfers;
  private readonly timer: NodeJS.Timeout | undefined;
  private readonly talk: TalkHere | undefined;

  constructor(private readonly deps: CoverHereDeps) {
    this.up = this.now();
    this.transfers = new MoveTransfers(() => this.now());
    const kept = deps.file ? BookFile.safeParse(readJson(deps.file)) : undefined;
    this.copies = Object.fromEntries(Object.entries(kept?.success ? kept.data.copies : {}).flatMap(([id, raw]) => {
      const c = Copy.safeParse(raw);
      return c.success ? [[id, { ...c.data, given: mindIn(c.data.given) ?? EMPTY_MIND, mind: mindIn(c.data.mind) ?? EMPTY_MIND } as unknown as CopyOf]] : [];
    }));
    const covers: CoverEngine = {
      left: (s, what) => this.leave(s, what),
      said: (s, runId, said) => this.keepSaid(s.id, runId, said),
      pick: (id) => this.copies[id]?.pick,
      tz: (id) => this.copies[id]?.tz,
      ranSince: (id, since) => (this.copies[id]?.ran?.since === since ? this.copies[id]!.ran!.n : 0),
      planUsed: (s) => {
        const c = this.copies[s.id];
        return c && deps.planUsed(c.owner, coverAgent(c.pick));
      },
    };
    this.engine = deps.engine({ held: (s) => this.held(s), covers });
    this.port = this.engine.coverPort();
    this.engine.onRunEnd((s, run) => {
      this.ran(s.id, run.trigger.slot);
      const owner = this.copies[s.id]?.owner;
      if (owner !== undefined) this.talk?.ran(owner, run);
    });
    // One whose line in the book didn't read never runs again here, but what it did still goes home.
    for (const s of this.port.items()) if (!this.copies[s.id]) this.copies = { ...this.copies, [s.id]: orphan(s) };
    this.copies = Object.fromEntries(Object.entries(this.copies).filter(([id]) => this.port.items().some((s) => s.id === id)));
    for (const [id, c] of Object.entries(this.copies)) this.port.chats.setMind(id, c.mind);
    this.resume();
    this.talk = deps.talk?.({
      now: () => this.now(),
      up: this.up,
      port: () => this.engine.talkPort(),
      copies: (peer) => this.port.items().filter((s) => this.copies[s.id]?.owner === peer),
      runs: (id) => {
        const s = this.port.items().find((x) => x.id === id);
        const c = this.copies[id];
        return s !== undefined && c !== undefined && this.isLive(s, c);
      },
      member: deps.member,
      signedIn: (peer, id) => {
        const s = this.port.items().find((x) => x.id === id);
        const c = this.copies[id];
        return s !== undefined && c !== undefined && deps.agents(peer).includes(coverAgent(thinksWith(s, c.pick)));
      },
      planUsed: (peer, id) => {
        const s = this.port.items().find((x) => x.id === id);
        return s && deps.planUsed(peer, coverAgent(thinksWith(s, this.copies[id]?.pick ?? {})));
      },
      tz: (id) => this.copies[id]?.tz,
      tell: (id, text) => this.keepSaid(id, undefined, { at: this.now(), tell: text }),
    });
    const every = deps.tickMs ?? TICK_MS;
    if (every > 0) {
      this.timer = setInterval(() => this.tick(), every);
      this.timer.unref?.();
    }
  }

  stop(): void {
    clearInterval(this.timer);
    this.talk?.stop();
    this.keepMinds();
    this.save();
    this.engine.stopAll();
  }

  private get packageMax(): number {
    return this.deps.packageMax ?? PACKAGE_MAX;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- when a copy runs

  private held(s: Sentinel): boolean {
    const c = this.copies[s.id];
    return !c || !this.isLive(s, c) || this.lacking.has(s.id) || c.stuck !== undefined;
  }

  private isLive(s: Pick<Sentinel, 'access'>, c: CopyOf): boolean {
    const keepers = Object.values(c.keepers);
    // One a computer has a newer version of (or a newer slot) isn't run as it was.
    if (keepers.some((k) => k.stamp !== k.has)) return false;
    return coversNow(s.access, keepers.map((k) => ({ seen: k.seen, ...(k.left !== undefined ? { left: k.left } : {}), ...(k.leased ? { leased: true } : {}) })), this.now(), this.up) && !this.cant(c.owner);
  }

  /** Why nothing of this member runs here, in words. */
  private cant(peer: string): string | undefined {
    if (!this.deps.member(peer)) return 'You are not a member of this factory';
    return undefined;
  }

  /** Each half minute: whose computers went, what the copies lack here now, then the clock. */
  tick(): void {
    this.sweep();
    this.look();
    const live = this.port.items().filter((s) => !this.held(s)).map((s) => s.id).sort().join(' ');
    if (live !== this.live) {
      this.live = live;
      this.port.heldChanged();
    }
    this.talk?.look();
    this.engine.tick();
    this.keepMinds();
    this.save();
  }

  /** What each copy lacks here; one that wasn't tried any more gets a fresh try once the factory has something else. */
  private look(): void {
    const lacking = new Map<string, string>();
    for (const s of this.port.items()) {
      const c = this.copies[s.id];
      if (!c || !this.isLive(s, c)) continue;
      const why = this.lacks(s, c);
      if (why) lacking.set(s.id, why);
      if (c.stuck && this.deps.has(s) !== c.stuck.has) this.change(s.id, { stuck: undefined, tries: 0 });
    }
    this.lacking = lacking;
  }

  private lacks(s: Sentinel, c: CopyOf): string | undefined {
    const { place } = this.deps;
    const { findProject } = this.engine.syncPort();
    const gone = s.away ?? s.steps.find((st) => st.in && !findProject(st.in))?.in;
    if (gone && !findProject(gone)) return `${place()} doesn’t have the project ${gone.name}`;
    const env = this.port.env(s.projectId, s.id);
    const missing = c.needs.filter((n) => env[n] === undefined);
    if (missing.length) return `${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''} ${missing.length === 1 ? 'isn’t' : 'aren’t'} set on ${place()}`;
    const agents = new Set(this.deps.agents(c.owner));
    for (const st of s.steps) {
      if (st.kind !== 'claude') continue;
      const choices = coverChoices(st, c.pick);
      if (!choices.some((x) => agents.has(coverAgent(x)))) return `You aren’t signed in to ${choices[0] && coverAgent(choices[0]) === 'codex' ? 'Codex' : 'Claude'} on ${place()}`;
    }
    return undefined;
  }

  // ---- what its owner's computer says

  /**
   * A computer of `peer` says it is here, or goes. From this call on its copies wait (it is here), so
   * the slots and cursors answered are the last word: nothing runs here after them. The answer says
   * what to take; what it took before goes from here now.
   */
  say(peer: string, name: string, msg: CoverSayOf): CoverHeardOf {
    const now = this.now();
    this.takenBy(peer, new Set(msg.took ?? []), new Set(msg.tookLeft ?? []));
    const named = new Map(msg.items);
    const me = msg.computer.id;
    const given = new Set(msg.gives ?? []);
    for (const [id, c] of this.of(peer)) {
      const stamp = named.get(id);
      const { [me]: mine, ...others } = c.keepers;
      if (stamp === undefined) {
        if (mine) this.change(id, { keepers: others });
        continue;
      }
      // Given up while it is on: counted from when it first said so, as each word would start the wait again.
      this.change(id, { keepers: { ...others, [me]: { seen: now, ...(given.has(id) || msg.state === 'leaves' ? { left: mine?.left ?? now } : {}), ...(msg.leased ? { leased: true } : {}), ...(mine?.stamp !== undefined ? { stamp: mine.stamp } : {}), has: stamp } } });
    }
    // It is here: from this line on nothing of theirs is posted or answered from here.
    this.talk?.computer(peer, me, msg.state, msg.leased === true);
    const why = this.cant(peer);
    if (!why) for (const item of msg.put ?? []) if (named.get(item.sentinel.id) === item.stamp) this.accept(peer, name, me, item, { ...(given.has(item.sentinel.id) ? { left: this.copies[item.sentinel.id]?.keepers[me]?.left ?? now, given: true as const } : msg.state === 'leaves' ? { left: now } : {}), ...(msg.leased ? { leased: true } : {}) });
    // Its computer is back: what waited its turn here, or was trying again, is that computer's.
    this.port.heldChanged();
    this.keepMinds();
    const back = this.of(peer).filter(([, c]) => !Object.keys(c.keepers).length || c.keepers[me]).flatMap(([id, c]) => this.back(id, c) ?? []);
    // One no computer keeps any more goes, once what it did is home.
    for (const [id, c] of this.of(peer)) if (!Object.keys(c.keepers).length && !back.some((b) => b.id === id)) this.drop(id);
    this.save();
    const want = why ? [] : msg.items.filter(([id, stamp]) => (this.copies[id] ? this.copies[id]!.owner === peer && this.copies[id]!.keepers[me]?.stamp !== stamp : SENTINEL_ID.test(id))).map(([id]) => id);
    const has = this.port.items().filter((s) => given.has(s.id) && this.copies[s.id]?.owner === peer && !this.held(s)).map((s) => s.id);
    return { v: 1, ...(why ? { why } : {}), want, back, gives: has };
  }

  /** What a member's computer says about posting and answering from here (cover-talk.ts). */
  tellTalk(peer: string, msg: CoverTalk): unknown {
    if (!this.talk) throw new Error('Unknown method sentinel.coverTalk');
    return this.talk.tell(peer, msg);
  }

  /** The connections members gave: masked wherever text leaves this computer. */
  secretValues = (): string[] => this.talk?.secretValues() ?? [];

  private of = (peer: string): Array<[string, CopyOf]> => Object.entries(this.copies).filter(([, c]) => c.owner === peer);

  /** A copy as its computer has it now. */
  private accept(peer: string, name: string, computer: string, item: CoverItemOf, { given, ...how }: { readonly left?: number; readonly leased?: boolean; readonly given?: true }): void {
    const { id } = item.sentinel;
    const had = this.copies[id];
    if ((had && had.owner !== peer) || !SENTINEL_ID.test(id) || (!had && this.of(peer).length >= COVER_ITEMS_MAX)) return;
    // Two computers of yours keep it: the later change is the one that runs, and the latest slot.
    const was = this.port.items().find((s) => s.id === id);
    const { projectId: _p, away: _a, team: _t, from: _f, changedBy: _c, pausedWhy: _w, askedBy: _b, ...rest } = item.sentinel;
    // The computer looked already; what belongs to a computer never runs here, whoever sent it.
    if (whyStays(rest, { pick: () => item.pick })) return;
    const projectId = item.project && this.engine.syncPort().findProject(item.project);
    const slot = Math.max(item.slot ?? 0, had?.slot ?? 0) || undefined;
    const does = digest([rest.trigger, rest.steps, rest.access, rest.limits, item.project, item.needs, item.pick]);
    const keepers: Keepers = { ...had?.keepers, [computer]: { seen: this.now(), ...how, stamp: item.stamp, has: item.stamp } };
    if (had && was && was.updatedAt > rest.updatedAt) {
      this.change(id, { keepers, slot });
      if (slot !== undefined && slot > (was.lastScheduledAt ?? 0)) this.port.put({ ...was, lastScheduledAt: slot });
      return;
    }
    // It runs here now, and only what came of that changed at its computer: what it knows here is newer.
    if (given && had && was && had.does === does && was.updatedAt === rest.updatedAt) {
      this.change(id, { keepers, slot, ran: item.ran });
      if (slot !== undefined && slot > (was.lastScheduledAt ?? 0)) this.port.put({ ...was, lastScheduledAt: slot });
      return;
    }
    const mind = item.mind ?? EMPTY_MIND;
    const cursor = item.cursor === undefined ? undefined : JSON.stringify(item.cursor);
    this.copies = {
      ...this.copies,
      [id]: {
        ...(had ?? { left: [], said: {}, thought: [] }),
        owner: peer,
        name,
        does,
        needs: item.needs,
        pick: item.pick,
        ...(slot !== undefined ? { slot } : {}),
        ...(cursor !== undefined ? { cursor } : { cursor: undefined }),
        keepers,
        tz: item.tz,
        ran: item.ran,
        tries: had?.does === does ? had.tries : 0,
        stuck: had?.does === does ? had.stuck : undefined,
        given: mind,
        mind,
        files: Object.fromEntries((item.files ?? []).map((f) => [f.name, digest(f.data)])),
      },
    };
    this.port.put(
      { ...rest, askedBy: { kind: 'member', id: peer, name }, ...(projectId ? { projectId } : item.project ? { away: item.project } : {}), paused: false, ...(slot !== undefined ? { lastScheduledAt: slot } : {}) },
      { value: item.cursor },
    );
    this.takeFiles(id, item);
    this.port.chats.setMind(id, mind);
    this.port.chats.setAsk(id, item.asks === undefined ? undefined : { id: 'at-home', text: ' ', choices: [], at: item.asks });
    this.takeNumbers(id, item);
  }

  /** Its folder as its computer has it now. */
  private takeFiles(id: string, item: CoverItemOf): void {
    this.port.files.clear(id);
    for (const f of item.files ?? []) this.port.files.write(id, f.name, new Uint8Array(Buffer.from(f.data, 'base64')));
  }

  /** What it made or changed here, while it fits: its computer gets it with the runs. */
  private filesFrom(id: string, c: CopyOf, room: number): CoverFile[] {
    let left = room;
    return this.port.files.list(id).flatMap((f) => {
      const got = f.size <= left ? this.port.files.read(id, f.name) : undefined;
      const data = got && Buffer.from(got.bytes).toString('base64');
      if (!got || !data || c.files?.[f.name] === digest(data)) return [];
      left -= f.size;
      return [{ name: f.name, at: got.at, data }];
    });
  }

  /** Its last numbers, for an agent that reads them; what a run here kept meanwhile stays. */
  private takeNumbers(id: string, item: CoverItemOf): void {
    const mine = new Set(this.port.runsOf(id).map((r) => r.id));
    for (const n of item.numbers ?? []) {
      if (n.meta) this.port.metricFiles.setMeta(id, n.name, n.meta);
      const kept = this.port.metricFiles.read(id, n.name).filter((l) => mine.has(l.runId));
      this.port.metricFiles.putAll(id, n.name, [...n.lines.filter((l) => !mine.has(l.runId)), ...kept]);
    }
    if (item.numbers?.length) this.port.numbersCame(id);
  }

  // ---- what happened here

  /** It ran, and not for lack of anything: what was left of its schedule before is done with. */
  private ran(id: string, slot: number | undefined): void {
    const c = this.copies[id];
    if (!c) return;
    this.change(id, { tries: 0, ...(slot !== undefined ? { slot: Math.max(c.slot ?? 0, slot), left: c.left.filter((l) => l.trigger.slot === undefined) } : {}) });
    this.save();
  }

  /** Something its computer does instead; two tries in a row that lacked something, and it isn't tried here for now. */
  private leave(s: Sentinel, what: LeftThere): void {
    const c = this.copies[s.id];
    // One that was to answer a question: the question itself goes to the computer.
    if (!c || this.engine.leftAsk(what.trigger.ask)) return;
    const payload = capPayload(what.trigger.payload);
    const { payload: _p, ...trigger } = what.trigger;
    const left: CoverLeft = { id: `lf_${randomBytes(6).toString('hex')}`, by: what.by, why: what.why.slice(0, 400), at: what.at, trigger: { ...trigger, ...(payload !== undefined ? { payload } : {}) } };
    // However many slots were left, the schedule catches up once: the clock there does it.
    const kept = trigger.slot === undefined ? c.left : c.left.filter((l) => l.trigger.slot === undefined);
    const tries = what.tried ? c.tries + 1 : c.tries;
    this.change(s.id, { left: [...kept, left].slice(-LEFT_KEPT), tries, ...(tries >= COVER_TRIES ? { stuck: { has: this.deps.has(s), why: left.why } } : {}) });
    this.save();
  }

  private keepSaid(id: string, runId: string | undefined, said: CoverSaid): void {
    const c = this.copies[id];
    if (!c) return;
    // As much as its computer takes, the newest.
    const one = fits(said);
    this.change(id, runId === undefined ? { thought: [...c.thought, one].slice(-COVER_SAID_MAX) } : { said: { ...c.said, [runId]: [...(c.said[runId] ?? []), one].slice(-COVER_SAID_MAX) } });
    this.save();
  }

  /** What the computer lacks of one, or undefined when it has everything. */
  private back(id: string, c: CopyOf): CoverBack | undefined {
    const runs = this.port.runsOf(id);
    const ready = runs.filter((r) => !isLive(r.state) || r.state === 'needs-you');
    const going = ready.length < runs.length;
    // One still going may yet be left for the computer: its slot isn't done (the computer waits for it).
    const slot = Math.max(0, ...ready.map((r) => r.trigger.slot ?? 0));
    const seen = this.port.cursor(id);
    const moved = seen !== undefined && JSON.stringify(seen) !== c.cursor;
    const mind = mindMoved(c.given, c.mind);
    const waits = (c.stuck?.why ?? this.lacking.get(id))?.slice(0, 400);
    if (!ready.length && !going && !moved && !c.left.length && !mind && !c.thought.length && !waits) return undefined;
    return {
      id,
      ...(slot ? { slot } : {}),
      ...(moved ? { cursor: seen } : {}),
      runs: ready.map((r) => r.id),
      going,
      left: c.left,
      ...(waits ? { waits } : {}),
      ...(mind || c.thought.length ? { mind: { id: `mi_${digest([mind, c.thought])}`, ...(mind ?? { gone: [], moments: [], thoughts: [] }), said: c.thought } } : {}),
    };
  }

  /** What the computer has now goes from here: runs with their files and chats, what was left for it, what was thought. */
  private takenBy(peer: string, took: ReadonlySet<string>, others: ReadonlySet<string>): void {
    if (!took.size && !others.size) return;
    for (const [id, c] of this.of(peer)) {
      const gone = this.port.runsOf(id).filter((r) => took.has(r.id));
      const slot = Math.max(c.slot ?? 0, ...gone.map((r) => r.trigger.slot ?? 0)) || undefined;
      for (const r of gone) this.port.letGo(r.id);
      const thought = this.back(id, c)?.mind;
      const said = Object.fromEntries(Object.entries(c.said).filter(([runId]) => !took.has(runId)));
      this.change(id, { slot, said, left: c.left.filter((l) => !others.has(l.id)), ...(thought && others.has(thought.id) ? { given: c.mind, thought: [] } : {}) });
    }
  }

  /**
   * Runs with all they left, in one package → its token and how many pieces. As many as it holds, in the
   * order asked: it ends before the one that doesn't fit, which comes with the next. One that is too big
   * alone goes without the documents that don't fit, and says which.
   */
  take(peer: string, ids: readonly string[]): { readonly token: string; readonly chunks: number } {
    const mine = new Map(this.of(peer).flatMap(([id, c]) => this.port.runsOf(id).map((r) => [r.id, { id, c, r }] as const)));
    const runs: CoverRun[] = [];
    let full = 0;
    for (const runId of ids.slice(0, COVER_RUNS_MAX)) {
      const at = mine.get(runId);
      if (!at) continue;
      const size = this.port.folders.list(runId).reduce((n, f) => n + f.size, 0);
      if (runs.length && full + size > this.packageMax) break;
      full += size;
      runs.push({ run: withoutPlace(at.r), ...this.filesOf(at.r), said: at.c.said[runId] ?? [] });
    }
    const packed = new Set(runs.map((r) => r.run.id));
    const numbers = [...new Set(runs.map((r) => r.run.sentinelId))].flatMap((id) => {
      const meta = this.port.metricFiles.meta(id);
      const names = this.port.metricFiles.list().find((m) => m.sentinelId === id)?.names ?? [];
      const own = names.flatMap((name) => {
        const lines = this.port.metricFiles.read(id, name).filter((l) => packed.has(l.runId));
        return lines.length ? [{ name, ...(meta[name] ? { meta: meta[name] } : {}), lines }] : [];
      });
      return own.length ? [{ id, numbers: own }] : [];
    });
    const files = [...new Set(runs.map((r) => r.run.sentinelId))].flatMap((id) => {
      const made = this.filesFrom(id, this.copies[id]!, this.packageMax - full);
      full += made.reduce((n, f) => n + f.data.length, 0);
      return made.length ? [{ id, files: made }] : [];
    });
    const pkg: CoverPackageOf = { v: 1, has: [...packed], runs, numbers, files };
    return this.transfers.send(pkg, 'What your whales did');
  }

  chunk = (token: string, n: number): string => this.transfers.chunk(token, n);

  /** A run's files, whole, and its documents while they fit a package. */
  private filesOf(r: RunSummary): Pick<CoverRun, 'files' | 'documents' | 'without'> {
    const { folders } = this.port;
    const files: Record<string, string> = {};
    const documents: Record<string, string> = {};
    const without: string[] = [];
    const listed = folders.list(r.id);
    const isDocument = (name: string): boolean => name.startsWith(`${FILES_DIR}/`);
    for (const name of ['trigger.json', ...r.steps.map((_, i) => `step-${i + 1}.json`), ...listed.map((f) => f.name).filter((n) => !isDocument(n))]) {
      const text = folders.read(r.id, name);
      if (text !== undefined) files[name] = text;
    }
    let room = this.packageMax - Object.values(files).reduce((n, t) => n + t.length, 0);
    for (const f of listed) {
      if (!isDocument(f.name)) continue;
      const name = f.name.slice(FILES_DIR.length + 1);
      const bytes = f.size <= room ? folders.readDocument(r.id, name) : undefined;
      if (!bytes) {
        without.push(name);
        continue;
      }
      room -= f.size;
      documents[name] = Buffer.from(bytes).toString('base64');
    }
    return { files, documents, without };
  }

  // ---- the end of one

  /** A member left, or was removed: nothing of theirs stays. */
  forget(peer: string): void {
    this.talk?.forget(peer);
    for (const [id] of this.of(peer)) this.drop(id);
    this.save();
  }

  private drop(id: string): void {
    for (const r of this.port.runsOf(id)) this.port.letGo(r.id);
    this.port.drop(id);
    this.port.files.clear(id);
    const { [id]: _gone, ...rest } = this.copies;
    this.copies = rest;
  }

  /** Computers that never came back: their copies go. */
  private sweep(): void {
    const now = this.now();
    for (const [id, c] of Object.entries(this.copies)) {
      const last = Math.max(0, ...Object.values(c.keepers).map((k) => k.seen));
      if (last && now - last > COVER_KEEP_MS) this.drop(id);
    }
  }

  /**
   * After a restart here: a run that was going stopped with it. One that only looks is its computer's to
   * do again; one that may have changed something is told as it ended.
   */
  private resume(): void {
    for (const s of this.port.items()) {
      for (const r of this.port.runsOf(s.id)) {
        if (s.access !== 'look' || !CLOSED.test(r.headline)) continue;
        this.port.letGo(r.id);
        this.leave(s, { by: r.by, trigger: r.trigger, at: r.startedAt, why: 'Beluga started again there while it ran' });
      }
    }
  }

  private change(id: string, patch: Partial<CopyOf>): void {
    const c = this.copies[id];
    if (c) this.copies = { ...this.copies, [id]: { ...c, ...patch } };
  }

  /** The minds live in the copies' chats while they think, and in the book across a restart. What a run said goes with it. */
  private keepMinds(): void {
    for (const [id, c] of Object.entries(this.copies)) {
      const mind = this.port.chats.mindOf(id);
      if (mind !== c.mind) this.change(id, { mind });
      const said = Object.entries(c.said).filter(([runId]) => this.port.hasRun(runId));
      if (said.length < Object.keys(c.said).length) this.change(id, { said: Object.fromEntries(said) });
    }
  }

  private save(): void {
    if (!this.deps.file) return;
    const text = JSON.stringify(this.copies);
    if (text === this.saved) return;
    this.saved = text;
    writeJson(this.deps.file, { v: 1, copies: this.copies });
  }
}

/** A copy the book has lost the rest of: nobody keeps it, so it never runs. */
const orphan = (s: Sentinel): CopyOf => ({ owner: memberOf(s), name: s.askedBy?.name ?? '', does: '', needs: [], pick: {}, keepers: {}, left: [], tries: 0, said: {}, given: EMPTY_MIND, mind: EMPTY_MIND, thought: [] });

/** What it thinks with, as its thoughts do: its own choice for them, else what its computer picked. */
const thinksWith = (s: Sentinel, pick: ModelChoice): ModelChoice => {
  const { model, runtime, runsWith } = thoughtFields(botOf(s)) as ModelChoice;
  return model || runtime || runsWith ? { ...(model ? { model } : {}), ...(runtime ? { runtime } : {}), ...(runsWith ? { runsWith } : {}) } : pick;
};

/** What was said, as long as it may be on its way home. */
const fits = (said: CoverSaid): CoverSaid => {
  const thought = said.thought === undefined ? {} : { thought: said.thought.slice(0, 2000) };
  return 'ask' in said ? { at: said.at, ask: said.ask.slice(0, 1000), choices: said.choices.slice(0, 10).map((c) => c.slice(0, 200)), ...thought } : { at: said.at, tell: said.tell.slice(0, 8000), ...thought };
};

const digest = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('base64url').slice(0, 24);

/** A run without what means something here only: its conversations (they go), its worktrees, where its report lies, whose accounts. */
function withoutPlace(r: RunSummary): RunSummary {
  const { channel: _c, report: _r, team: _t, works: _w, worktreeId: _i, ...rest } = r;
  return { ...rest, steps: r.steps.map(({ channel: _s, ...st }) => st), ...(r.channel || r.steps.some((st) => st.channel) ? { putAway: true as const } : {}) };
}

/** The standby copies on this factory, for the API. */
const all = new WeakMap<object, CoverHere>();
export const attachCoverHere = (session: object, c: CoverHere | undefined): void => void (c ? all.set(session, c) : all.delete(session));
export const coverHereOf = (session: object): CoverHere | undefined => all.get(session);
export function needCoverHere(session: object): CoverHere {
  const c = all.get(session);
  if (!c) throw new Error('This computer doesn’t cover for others.');
  return c;
}
