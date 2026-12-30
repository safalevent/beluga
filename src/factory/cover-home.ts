import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { NoticeEvent } from '../core/notify.js';
import { safeFileName } from '../core/sentinel/columns.js';
import { COVER_ACK_MAX, COVER_FILES_MAX, type CoverFile, COVER_ITEMS_MAX, COVER_LINES, COVER_RUNS_MAX, type CoverBack, type CoverHeardOf, CoverItem, type CoverItemOf, type CoverMind, type CoverNumbers, type CoverPackageOf, type CoverRun, type CoverSaid, type CoverSayOf, heardIn, packageIn } from '../core/sentinel/cover-model.js';
import type { CoverPort } from '../core/sentinel/cover-port.js';
import { COVER_BRIEF_MS, COVER_GRACE_MS, COVER_FORGOTTEN_MS, COVER_HOLD_MS, COVER_LEASE_MS, COVER_OVER_MS, COVER_SAY_MS, COVER_SKEW_MS, COVER_WAKE_MS, type CoverContext, type CoverView, type TalkView, cantCover, mindWith, sameWork, waitsHere, whatIsCovered } from '../core/sentinel/cover.js';
import { failedOnModel } from '../core/sentinel/fallback.js';
import { portable } from '../core/sentinel/account-sync.js';
import type { MetricLine } from '../core/sentinel/metrics.js';
import { type MetricSeries, type RunSummary, type Sentinel, firstLine, isLive } from '../core/sentinel/model.js';
import { variablesOf } from '../core/sentinel/move.js';
import { defOf, whaleNeeds } from '../core/sentinel/whale-def.js';
import { awayLine } from '../shared/factory-away.js';
import { canonical, writeJson } from '../net/mesh/files.js';
import { MOVE_CHUNK } from '../core/move-transfer.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import type { FactoryView } from '../shared/factory.js';
import { type CoverKept, NOTHING_KEPT, readKept } from './cover-kept.js';
import { MEMBER_REFUSED } from './member-coverage.js';

/**
 * Your computer's side of a factory that covers for it (BLG-1810, core/sentinel/cover.ts). While it
 * is on, it says so every minute and keeps a standby copy of each sentinel that may go there. When it
 * quits or goes to sleep it says that, and gives them up. When it is back it asks before it starts
 * anything: the answer stops the copies and says up to where they came, so its own clock and event
 * triggers go on from there; then it takes the runs, which become its own.
 */

/** Looks at itself this often: whether it is time to say something, and whether it slept. */
const BEAT_MS = 15_000;
/** A run there still goes: asked again this soon. */
const SOON_MS = 10_000;
/** After it said it goes, it says nothing for this long (a Mac about to sleep still runs for a moment). */
const GONE_QUIET_MS = 45_000;
/** What the talk part may take before the cover goes on. */
const TALK_MS = 20_000;
/** What it may take to say it goes, before the computer goes anyway. */
const GOODBYE_MS = 2_500;
/** Copies go in messages of about this much (a frame of the link holds 8 MB), this many at one look. */
const PUT_BYTES = 3 * 1024 * 1024;
const PUTS = 6;
/** Runs of one sentinel that speak in its chat when they come home. */
const SPEAK = 20;
/** Runs a sentinel looks at to notice something, as after a run here. */
const NOTICE_RUNS = 6;
/** A table or a text of a kept number that goes along, at most. */
const NUMBER_MAX = 32 * 1024;
/** Of its thoughts, the ones how often it may think is counted by. */
const DAY = 24 * 60 * 60_000;

const FILE = /^(?:step-\d{1,3}\.(?:txt|json)|report\.md|trigger\.json)$/;
/** How often a computer that doesn't tell the factory is written down again. */
const SEEN_EVERY_MS = 60 * 60_000;
/** The factory comes first for one and doesn't run it (it lacks something, or another computer of yours has it): asked again after this long. */
const GIVE_AGAIN_MS = 30 * 60_000;

export interface CoverHomeDeps extends Omit<CoverContext, 'items' | 'elsewhere'> {
  readonly port: CoverPort;
  /** ~/.beluga/sentinel-cover.json; null: in memory (tests). */
  readonly file: string | null;
  /** The factory picked in Settings ('' none). */
  readonly factory: () => string;
  readonly setFactory: (id: string) => void;
  /** The factories as they last showed themselves, and whether this account is still in one. */
  readonly factories: () => readonly FactoryView[];
  readonly joined: (id: string) => boolean;
  readonly call: (factory: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly computer: () => { readonly id: string; readonly name: string };
  readonly projectRef: (projectId: string) => { readonly name: string; readonly origin?: string } | undefined;
  /** This computer's time zone. */
  readonly tz: () => string;
  /** Your other computers linked now: the sentinels each keeps, and whether it tells the factory when it is on (an older Beluga doesn't). */
  readonly others?: () => ReadonlyArray<{ readonly id: string; readonly sentinels: readonly string[]; readonly tells: boolean }>;
  /** The factory comes before this computer for it (shared/whale-places.ts). */
  readonly factoryFirst?: (s: Sentinel) => boolean;
  readonly notify: (e: NoticeEvent) => void;
  /** Its part in posting and answering for your whales (talk-home.ts). */
  readonly talk?: CoverTalkHome;
  readonly now?: () => number;
  /** 0: only when asked (the tests). */
  readonly beatMs?: number;
  readonly log?: (line: string) => void;
}

/** What the cover tells the part that talks. */
export interface CoverTalkHome {
  readonly sync: (factory: string) => Promise<void>;
  readonly tidy: () => Promise<void>;
  /** `away`: it ran while your computers were off, not because the factory comes first. */
  readonly came: (runs: readonly RunSummary[], away: (whale: string) => boolean) => void;
  readonly changed: () => void;
  readonly shown: () => TalkView | undefined;
}

/** What came home, for the one line about it. */
interface Came {
  readonly s: Sentinel;
  readonly run: RunSummary;
}

export class CoverHome {
  private kept: CoverKept;
  /** It heard from the factory since it started or woke. */
  private heard = false;
  private until: number;
  private quietUntil = 0;
  private lastBeat: number;
  private lastSaid = Number.NEGATIVE_INFINITY;
  private lastHeard = Number.NEGATIVE_INFINITY;
  private wokeAt = Number.NEGATIVE_INFINITY;
  /** The factory last heard that it is here on a lease. */
  private leased = false;
  /** As it was when the last word went out: it had been away from the factory, and these waited here for it. */
  private away = true;
  private waited: ReadonlySet<string> = new Set();
  /** What was done with here already, also when it couldn't be written down yet. */
  private readonly handled = new Set<string>();
  /** Runs that came and didn't read: not asked for again. */
  private readonly unread = new Set<string>();
  /** Something changed that the factory should hear of soon. */
  private news = true;
  /** Sentinels with a run still going there. */
  private going: ReadonlySet<string> = new Set();
  private waitsThere: ReadonlyMap<string, string> = new Map();
  private problem: string | undefined;
  private taking = false;
  /** Copies the factory didn't take, by their stamp. */
  private readonly refused = new Map<string, string>();
  /** Those it gives: since when the factory hasn't said that it has them. */
  private readonly unsure = new Map<string, number>();
  /** Those it doesn't give for now, and until when. */
  private readonly notNow = new Map<string, number>();
  /** The factory's Beluga, when it takes nothing while this computer is on. */
  private older: string | undefined;
  /** Those it had as the last word went out: what happened there since counts, given on or taken back. */
  private hadGiven: ReadonlySet<string> = new Set();
  /** It said it goes: nothing it asked before counts any more. */
  private leaves = false;
  private talking: Promise<void> | undefined;
  private closed = false;
  private readonly timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: CoverHomeDeps) {
    const { kept, lost } = readKept(deps.file);
    // Nothing of it reads: the factory may have any of them.
    this.kept = lost && deps.factory() ? { ...NOTHING_KEPT, factory: deps.factory(), known: deps.port.items().map((s) => s.id), gaveAt: this.now() } : kept;
    this.lastBeat = this.now();
    this.until = this.now() + COVER_HOLD_MS;
    this.picked();
    this.show();
    const every = deps.beatMs ?? BEAT_MS;
    if (every > 0) {
      this.timer = setInterval(() => void this.beat(), every);
      this.timer.unref?.();
      void this.beat();
    }
  }

  stop(): void {
    this.closed = true;
    clearInterval(this.timer);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- whether a sentinel waits here (SentinelsDeps.held)

  held(s: Sentinel): boolean {
    this.slept();
    if (this.kept.before.some((b) => b.holds.includes(s.id) && this.stillHolds(b))) return true;
    // Also in the moment after the setting changed, till that is dealt with (picked).
    const id = this.kept.factory;
    return Boolean(id) && this.deps.joined(id) && this.waits(s);
  }

  /** A factory that covered before may still run what it had: not once you left it, nor when it has surely let go. */
  private stillHolds = (b: CoverKept['before'][number]): boolean => this.now() < b.until && this.deps.joined(b.factory);

  private waits(s: Sentinel): boolean {
    const now = this.now();
    const { known, gaveAt, given, givenAt } = this.kept;
    if (given.includes(s.id)) {
      // One that changes something only comes back with the factory's word; one that looks also when nothing is heard any more.
      if (s.access !== 'look') return givenAt !== undefined && now < givenAt + COVER_OVER_MS;
      return now < this.until || now - this.lastHeard < COVER_GRACE_MS || this.going.has(s.id);
    }
    if (!known.includes(s.id)) return false;
    return waitsHere({ access: s.access, heard: this.heard, gave: gaveAt !== undefined && now < gaveAt + COVER_OVER_MS, going: this.going.has(s.id), lapsed: this.leased && now - this.lastHeard > COVER_LEASE_MS, until: this.until, now });
  }

  /** The factory runs it now, though this computer is on. */
  gone(id: string): boolean {
    const s = this.deps.port.items().find((x) => x.id === id);
    return Boolean(s && this.kept.given.includes(id) && this.waits(s));
  }

  /** Of what the factory has a copy of, what it is to run now. */
  private toGive(items: readonly CoverItemOf[]): string[] {
    const now = this.now();
    if (this.older !== undefined && this.older !== this.version()) this.older = undefined;
    if (this.older !== undefined || !this.deps.factoryFirst) return [];
    return items.map((x) => x.sentinel).filter((s) => (this.notNow.get(s.id) ?? 0) <= now && (this.kept.known.includes(s.id) || this.kept.given.includes(s.id)) && this.deps.factoryFirst!(s)).map((s) => s.id);
  }

  private version = (): string => this.view(this.kept.factory)?.version ?? '';

  /** What the factory answered about those: what it doesn't take, or can't run, is this computer's again (from the next word on). */
  private took(asked: readonly string[], heard: CoverHeardOf): void {
    const now = this.now();
    if (!heard.gives) {
      if (asked.length) this.older = this.version();
      this.keep({ given: [] });
      return;
    }
    const has = new Set(heard.gives);
    const lacks = new Set(heard.back.filter((b) => b.waits).map((b) => b.id));
    for (const id of [...this.unsure.keys()]) if (!asked.includes(id) || has.has(id)) this.unsure.delete(id);
    for (const id of asked) {
      if (has.has(id)) continue;
      const since = this.unsure.get(id) ?? now;
      this.unsure.set(id, since);
      if (!lacks.has(id) && now - since < COVER_GRACE_MS) continue;
      this.notNow.set(id, now + GIVE_AGAIN_MS);
      this.unsure.delete(id);
      this.news = true;
    }
    // What isn't given any more was let go of with this answer; a run still going there is waited for (going).
    this.keep({ given: [...asked] });
  }

  /** It doesn't know yet what the factory did, or whether it still talks: for about a minute, or until it answered. */
  awaits(): boolean {
    this.slept();
    return this.kept.factory !== '' && this.kept.known.length > 0 && this.deps.joined(this.kept.factory) && !this.heard && this.now() < this.until;
  }

  /** What it did is on its way here. */
  get isTaking(): boolean {
    return this.taking;
  }

  /** A long gap since the last look: the computer slept, and the factory may have what is due. */
  private slept(): void {
    const now = this.now();
    if (now - this.lastBeat <= 4 * BEAT_MS) return;
    this.lastBeat = now;
    this.wokeAt = now;
    this.heard = false;
    this.until = now + COVER_WAKE_MS + COVER_HOLD_MS;
    this.quietUntil = now + COVER_WAKE_MS;
    this.news = true;
    // Whoever listens here stops till the factory has: it may have talked while this one slept.
    this.deps.talk?.changed();
    this.show();
  }

  /** A sentinel, a run or a number changed: the factory's copy follows. */
  changed(): void {
    this.news = true;
  }

  // ---- the setting

  /** Pick the factory that covers for this computer ('' none). It is asked first: one that can't says why, and nothing changes. */
  async choose(id: string): Promise<void> {
    this.slept();
    if (id) {
      const f = this.view(id);
      if (!f) throw new Error('You are not in that factory');
      const why = cantCover(f);
      if (why) throw new Error(why);
      if (!f.online) throw new Error(`${f.name} can’t be reached now: try again when it is there`);
      const heard = await this.say(id, 'here', []).catch((err: unknown) => {
        throw new Error(this.words(err, f.name));
      });
      if (heard.why) throw new Error(heard.why);
    }
    await this.talking?.catch(() => undefined);
    this.deps.setFactory(id);
    this.picked();
    await this.beat();
  }

  /**
   * The factory in Settings is another one than the copies are on: the one before hears that it is over.
   * What may be going on there now, and changes something, waits here until it has said what it did.
   */
  private picked(): void {
    const id = this.deps.factory();
    const { factory: last, before, known, gaveAt } = this.kept;
    if (id === last) return;
    const now = this.now();
    const holds = this.deps.port.items().filter((s) => s.access !== 'look' && this.waits(s)).map((s) => s.id);
    const ended = last ? [{ factory: last, known: [...new Set([...known, ...this.kept.given])], holds, until: (gaveAt ?? now) + COVER_OVER_MS }] : [];
    // Back to one from before: it goes on from what it had.
    const again = before.find((b) => b.factory === id);
    this.keep({
      factory: id,
      known: again?.known ?? [],
      gaveAt: again?.holds.length ? again.until - COVER_OVER_MS : undefined,
      since: id ? now : undefined,
      given: [],
      givenAt: undefined,
      before: [...before.filter((b) => b.factory !== id && b.factory !== last), ...ended],
    });
    this.older = undefined;
    this.unsure.clear();
    this.notNow.clear();
    this.heard = false;
    this.leased = false;
    this.lastHeard = Number.NEGATIVE_INFINITY;
    this.going = new Set();
    this.waitsThere = new Map();
    this.problem = undefined;
    this.news = true;
    this.deps.port.heldChanged();
    this.show();
  }

  // ---- talking

  /** One look: says it is here when it is time, takes what the factory did, and tells one that no longer covers. */
  async beat(): Promise<void> {
    if (this.closed) return;
    this.slept();
    const now = this.now();
    this.lastBeat = now;
    if (this.talking) return this.talking;
    this.picked();
    this.noteOthers();
    if (now < this.quietUntil) return this.show();
    this.leaves = false;
    const due = now - this.lastSaid >= (this.going.size || this.kept.took.length || this.kept.tookLeft.length ? SOON_MS : this.news || !this.heard ? 0 : COVER_SAY_MS);
    const work = (async (): Promise<void> => {
      const id = this.kept.factory;
      if (id && due && this.view(id)?.online) await this.speak(id).catch((err: unknown) => this.failed(id, err));
      for (const old of this.kept.before) await this.over(old.factory).catch(() => undefined);
      await this.deps.talk?.tidy();
    })();
    this.talking = work;
    try {
      await work;
    } finally {
      this.talking = undefined;
      this.deps.talk?.changed();
      this.show();
    }
  }

  private async speak(id: string): Promise<void> {
    this.news = false;
    this.lastSaid = this.now();
    let items = this.items();
    let heard = await this.say(id, 'here', items);
    // It is quiet there from now on. What was said comes first, and which reports are out: then the runs.
    await this.talkedWith(id);
    await this.take(id, heard);
    let gave = false;
    // Once it has what happened there, its copies are the newest: asked for by their stamps.
    for (let i = 0; i < PUTS && !this.closed && !this.leaves; i++) {
      items = this.items();
      const put = this.toPut(items, heard.want);
      if (!put.length && !this.kept.took.length && !this.kept.tookLeft.length) break;
      // It has them from the moment they go out.
      this.keep({ known: [...new Set([...this.kept.known, ...put.map((x) => x.sentinel.id)])] });
      heard = await this.give(id, items, put);
      gave ||= put.length > 0;
      // Given, and still asked for: the factory doesn't take it as it is. Not again until it changes.
      for (const x of put) if (heard.want.includes(x.sentinel.id)) this.refused.set(x.sentinel.id, x.stamp);
      await this.take(id, heard);
    }
    // It has copies now, so it may have what they talk with.
    if (gave) await this.talkedWith(id);
    if (this.leaves) return;
    const wanted = new Set(heard.want);
    this.news ||= this.toPut(items, heard.want).length > 0;
    // The factory has its copy from now on: said in a moment that it is to run it.
    this.news ||= items.some((x) => !wanted.has(x.sentinel.id) && !this.kept.given.includes(x.sentinel.id) && (this.notNow.get(x.sentinel.id) ?? 0) <= this.now() && this.older === undefined && this.deps.factoryFirst?.(x.sentinel) === true);
    this.problem = heard.why;
    const there = heard.back.map((b) => b.id).filter((x) => this.kept.known.includes(x));
    this.keep({ known: [...new Set([...there, ...(heard.why ? [] : items.map((x) => x.sentinel.id).filter((x) => !wanted.has(x)))])] });
    this.deps.port.heldChanged();
  }

  /** What was said there, for a moment: the clock waits for the rest of the factory's word, and never long for this. */
  private async talkedWith(id: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.deps.talk?.sync(id), new Promise<void>((r) => ((timer = setTimeout(r, TALK_MS)), timer.unref?.()))]);
    clearTimeout(timer);
  }

  /** Copies on their way. A factory with an older Beluga refuses a whole message for one whale it can't read (a trigger it doesn't know): then each goes alone, and that one stays here. */
  private async give(id: string, items: readonly CoverItemOf[], put: readonly CoverItemOf[]): Promise<CoverHeardOf> {
    try {
      return await this.say(id, 'here', items, put);
    } catch (err) {
      if (!put.length || !UNREADABLE.test(err instanceof Error ? err.message : String(err))) throw err;
    }
    if (put.length === 1) {
      this.refused.set(put[0]!.sentinel.id, put[0]!.stamp);
      this.deps.log?.(`sentinel cover: ${put[0]!.sentinel.id} stays: the factory's Beluga can't read it yet`);
      return this.say(id, 'here', items);
    }
    let heard: CoverHeardOf | undefined;
    for (const x of put) heard = await this.give(id, items, [x]);
    return heard!;
  }

  /** The copies it wants, as many as one message holds. */
  private toPut(items: readonly CoverItemOf[], want: readonly string[]): CoverItemOf[] {
    const wanted = new Set(want);
    let room = PUT_BYTES;
    return items.filter((x) => {
      if (!wanted.has(x.sentinel.id) || this.refused.get(x.sentinel.id) === x.stamp) return false;
      // One the factory couldn't read would have the whole message refused.
      if (!CoverItem.safeParse(x).success) {
        this.refused.set(x.sentinel.id, x.stamp);
        this.deps.log?.(`sentinel cover: ${x.sentinel.id} stays: it can't be sent as it is`);
        return false;
      }
      const fits = room > 0;
      room -= JSON.stringify(x).length;
      return fits;
    });
  }

  /** One that covered before: what it still has comes home, then it deletes the copies. */
  private async over(id: string): Promise<void> {
    const drop = (): void => this.keep({ before: this.kept.before.filter((b) => b.factory !== id) });
    if (!this.deps.joined(id) || this.kept.before.some((b) => b.factory === id && !this.stillHolds(b))) return drop();
    if (!this.view(id)?.online) return;
    for (let i = 0; i < PUTS; i++) {
      const heard = await this.say(id, 'here', []);
      await this.take(id, heard);
      if (!heard.back.length) return drop();
      if (!this.kept.took.length && !this.kept.tookLeft.length) return;
    }
  }

  /** `items`: what it keeps now; `put`: the copies the factory asked for. */
  private async say(id: string, state: CoverSayOf['state'], items: readonly CoverItemOf[], put: readonly CoverItemOf[] = []): Promise<CoverHeardOf> {
    if (this.leaves && state === 'here') throw new Error('This computer goes');
    // As many as one message takes; the others with the next.
    const took = this.kept.took.slice(0, COVER_ACK_MAX);
    const tookLeft = this.kept.tookLeft.slice(0, COVER_ACK_MAX);
    const leased = state === 'here' && this.now() - this.wokeAt < COVER_BRIEF_MS;
    const { id: device, name } = this.deps.computer();
    const current = id === this.kept.factory;
    const gives = current && state === 'here' ? this.toGive(items) : [];
    // It may run them from the moment this goes out, whatever comes of the call.
    if (current && (gives.length || this.kept.given.length)) this.keep({ given: [...new Set([...this.kept.given, ...gives])], givenAt: this.now() });
    const msg: CoverSayOf = { v: 1, computer: { id: device, name: name.trim().slice(0, 80) || 'Computer' }, state, ...(leased ? { leased } : {}), items: items.map((x) => [x.sentinel.id, x.stamp]), ...(gives.length ? { gives } : {}), ...(put.length ? { put } : {}), ...(took.length ? { took } : {}), ...(tookLeft.length ? { tookLeft } : {}) };
    const sent = this.now();
    const waited = new Set(this.deps.port.items().filter((s) => this.held(s)).map((s) => s.id));
    const heard = heardIn(await this.deps.call(id, 'sentinel.coverSay', [msg]));
    // It slept while this was on its way: what the factory said then isn't how it is now.
    if (this.now() - sent > COVER_LEASE_MS) throw new Error('The answer came too late');
    this.waited = waited;
    // The factory takes nothing over in less: what it did, it did while this computer was away from it.
    this.away = !current || !this.heard || sent - this.lastHeard >= COVER_LEASE_MS;
    if (current) {
      this.lastHeard = sent;
      this.leased = leased;
      if (state === 'here') {
        this.hadGiven = new Set(this.kept.given);
        this.took(gives, heard);
      }
    }
    const [had, hadLeft] = [new Set(took), new Set(tookLeft)];
    this.keep({ took: this.kept.took.filter((x) => !had.has(x)), tookLeft: this.kept.tookLeft.filter((x) => !hadLeft.has(x)) });
    return heard;
  }

  private failed(id: string, err: unknown): void {
    const name = this.view(id)?.name ?? 'The factory';
    // One lost answer is nothing to tell; it asks again in a moment.
    if (this.isOlder(err) || this.now() - this.lastHeard > COVER_GRACE_MS) this.problem = this.words(err, name);
    this.news = true;
    this.deps.log?.(`sentinel cover: ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }

  /** A Beluga from before this answers that it doesn't know the call. */
  private isOlder(err: unknown): boolean {
    const text = err instanceof Error ? err.message : String(err);
    return /^Unknown method/.test(text) || text === MEMBER_REFUSED;
  }

  private words(err: unknown, name: string): string {
    const text = err instanceof Error ? err.message : String(err);
    return this.isOlder(err) ? `${name} runs an older Beluga: an admin updates it first` : `${name} didn’t answer: ${firstLine(text, 160)}`;
  }

  /**
   * It quits, shuts down or goes to sleep: the factory hears it, with what changed last. From here on
   * what may change something waits until the factory has answered again, whatever comes of this call.
   */
  async goodbye(): Promise<void> {
    const id = this.kept.factory;
    if (!id || !this.heard || !this.view(id)?.online || !this.kept.known.length) return;
    const now = this.now();
    this.leaves = true;
    this.keep({ gaveAt: now });
    this.heard = false;
    this.until = now + COVER_HOLD_MS;
    this.quietUntil = now + GONE_QUIET_MS;
    this.news = true;
    this.deps.port.heldChanged();
    // Quiet here first: what was read until now is the last word the factory gets.
    this.deps.talk?.changed();
    const told = (async (): Promise<void> => {
      // A word that is still on its way (it is here) goes first, so this one is the last.
      await this.talking?.catch(() => undefined);
      const items = this.items();
      const heard = await this.say(id, 'leaves', items);
      await this.deps.talk?.sync(id);
      const put = this.toPut(items, heard.want);
      if (!put.length) return;
      this.keep({ known: [...new Set([...this.kept.known, ...put.map((x) => x.sentinel.id)])] });
      await this.say(id, 'leaves', items, put);
    })().catch(() => undefined);
    await Promise.race([told, new Promise((r) => setTimeout(r, GOODBYE_MS).unref?.())]);
  }

  // ---- what the factory keeps

  private context(): CoverContext {
    const { pick, plastic, lacks, missing, elsewhereOnly } = this.deps;
    const silent = new Set(Object.values(this.kept.silent).flatMap((o) => o.ids));
    return { items: this.deps.port.items(), pick, elsewhere: (id) => silent.has(id), ...(plastic ? { plastic } : {}), ...(lacks ? { lacks } : {}), ...(missing ? { missing } : {}), ...(elsewhereOnly ? { elsewhereOnly } : {}) };
  }

  /**
   * Another computer of yours that doesn't tell the factory when it is on runs its schedules whatever
   * the factory does, so what it keeps isn't covered: also for a week after it was last seen here.
   */
  private noteOthers(): void {
    const now = this.now();
    const fresh = Object.fromEntries(Object.entries(this.kept.silent).filter(([, o]) => now - o.at < COVER_FORGOTTEN_MS));
    for (const o of this.deps.others?.() ?? []) {
      const had = fresh[o.id];
      delete fresh[o.id];
      if (o.tells || !o.sentinels.length) continue;
      fresh[o.id] = { at: had && now - had.at < SEEN_EVERY_MS ? had.at : now, ids: [...o.sentinels] };
    }
    this.keep({ silent: fresh });
  }

  private items(): CoverItemOf[] {
    // A project's variables are read once for all its sentinels.
    const envs = new Map<string | undefined, Readonly<Record<string, string>>>();
    const envOf = (s: Sentinel): Readonly<Record<string, string>> => {
      const env = envs.get(s.projectId) ?? this.deps.port.env(s.projectId, s.id);
      envs.set(s.projectId, env);
      return env;
    };
    return whatIsCovered(this.context()).goes.slice(0, COVER_ITEMS_MAX).flatMap((s) => {
      try {
        return [this.item(s, envOf(s))];
      } catch (err) {
        // One that can't be packed stays here; the others go.
        this.deps.log?.(`sentinel cover: ${s.id} stays: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }
    });
  }

  /** A standby copy: the sentinel, and what its next run needs. */
  private item(s: Sentinel, env: Readonly<Record<string, string>>): CoverItemOf {
    const { port } = this.deps;
    const project = s.projectId ? this.deps.projectRef(s.projectId) : undefined;
    const cursor = port.cursor(s.id);
    const thinks = (s.bot?.thinks ?? 'off') !== 'off';
    // Only an agent reads them.
    const numbers = thinks || s.steps.some((st) => st.kind === 'claude') ? port.metrics(s.id).flatMap(numbersOf) : [];
    const mind = port.chats.mindOf(s.id);
    const thoughts = mind.thoughts.filter((t) => this.now() - t.at < DAY || mind.thoughts.indexOf(t) >= mind.thoughts.length - 6);
    const asks = port.chats.askOf(s.id)?.at;
    const files = workFiles(port, s.id);
    const ran = s.limits.perDay ? port.ranToday(s.id) : undefined;
    const item: Omit<CoverItemOf, 'stamp'> = {
      sentinel: { ...portable(s), failures: s.failures } as Sentinel,
      ...(project ? { project } : {}),
      ...(s.lastScheduledAt !== undefined ? { slot: s.lastScheduledAt } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
      needs: [...new Set([...[...variablesOf(s), ...namedInCode(s)].filter((n) => env[n] !== undefined), ...port.ownVars(s.id)])].slice(0, 200),
      pick: port.pick(s.id) ?? this.deps.pick(s),
      tz: this.deps.tz(),
      ...(ran?.n ? { ran } : {}),
      ...(numbers.length ? { numbers } : {}),
      ...(thinks ? { mind: { moments: mind.moments, thoughts } } : {}),
      ...(thinks && asks !== undefined ? { asks } : {}),
      ...(files.length ? { files } : {}),
    };
    return { ...item, stamp: createHash('sha256').update(canonical(item)).digest('base64url').slice(0, 24) };
  }

  // ---- what happened there

  /**
   * First what the clock needs, at once and before anything here may start: the last slot that ran
   * there, what the event triggers saw, the moments that came. Then the runs. The factory is a computer
   * others run too, so it speaks only of the copies it had, and of what can have happened there: while
   * this computer was away from it, or in a run that still went when it came back.
   */
  private async take(id: string, heard: CoverHeardOf): Promise<void> {
    if (this.leaves) return;
    const { port } = this.deps;
    const current = id === this.kept.factory;
    const place = this.view(id)?.name ?? 'the factory';
    const known = new Set(current ? this.kept.known : (this.kept.before.find((b) => b.factory === id)?.known ?? []));
    const back = heard.back.filter((b) => known.has(b.id));
    const given = current ? this.hadGiven : new Set<string>();
    const happened = back.filter((b) => this.away || this.going.has(b.id) || given.has(b.id));
    for (const b of happened) this.settle(b);
    const going = new Set(back.filter((b) => b.going).map((b) => b.id));
    if (current) {
      this.going = going;
      this.waitsThere = new Map(back.flatMap((b) => (b.waits ? [[b.id, b.waits] as const] : [])));
      this.heard = true;
      this.keep({ gaveAt: undefined });
    } else this.keep({ before: this.kept.before.map((b) => (b.factory === id ? { ...b, holds: b.holds.filter((x) => going.has(x)) } : b)) });
    port.heldChanged();
    // What it left for this computer, or what waited its turn there: done here now. A slot is the clock's.
    for (const b of happened) for (const l of b.left) if (l.at <= this.now() + COVER_SKEW_MS) this.once(l.id, () => (given.has(b.id) ? this.doHere(b.id, l) : l.trigger.slot === undefined && this.doLeft(b.id, l)));
    this.settled(happened.flatMap((b) => [...b.left.map((l) => l.id), ...(b.mind ? [b.mind.id] : [])]));
    await this.takeRuns(id, back, known, place);
  }

  /** Something the factory hands over, done once, however often it is offered. */
  private once(key: string, act: () => unknown): void {
    if (this.handled.has(key) || this.kept.tookLeft.includes(key)) return;
    this.handled.add(key);
    act();
  }

  /** What was handed over is this computer's once it is on its disk: only then the factory hears so, and lets go. */
  private settled(keys: readonly string[]): void {
    const now = keys.filter((k) => this.handled.has(k) && !this.kept.tookLeft.includes(k));
    if (now.length && this.deps.port.flush()) this.keep({ tookLeft: [...this.kept.tookLeft, ...now] });
  }

  private async takeRuns(id: string, back: readonly CoverBack[], known: ReadonlySet<string>, place: string): Promise<void> {
    let missing = back.flatMap((b) => b.runs).filter((r) => !this.kept.took.includes(r) && !this.unread.has(r));
    if (!missing.length) return;
    this.taking = true;
    this.show();
    const came: Came[] = [];
    const lasts = new Set(back.flatMap((b) => b.runs.slice(-1)));
    try {
      while (missing.length && !this.closed && !this.leaves) {
        const asked = missing.slice(0, COVER_RUNS_MAX);
        const pkg = await this.fetch(id, asked);
        const has = pkg.has.filter((x) => asked.includes(x));
        // It has none of them any more.
        if (!has.length) break;
        const now = this.takeIn({ ...pkg, runs: pkg.runs.filter((r) => has.includes(r.run.id)) }, known, place);
        came.push(...now);
        this.deps.talk?.came(now.map(({ run }) => run), (whale) => !this.hadGiven.has(whale));
        this.speakFor(now, known, lasts);
        const read = new Set(pkg.runs.map((r) => r.run.id));
        for (const x of has) if (!read.has(x)) this.unread.add(x);
        // On this disk first: the factory deletes its own once it hears that they are here.
        if (!this.deps.port.flush()) throw new Error('What came back couldn’t be saved');
        this.keep({ took: [...this.kept.took, ...has.filter((x) => read.has(x))] });
        missing = missing.filter((x) => !has.includes(x));
      }
    } finally {
      this.taking = false;
      this.tell(came);
    }
  }

  private settle(b: CoverBack): void {
    const { port } = this.deps;
    const s = port.items().find((x) => x.id === b.id);
    if (!s) return;
    // Only later than the last one here, and never one still to come: that would keep it from running.
    const slot = b.slot !== undefined && b.slot > (s.lastScheduledAt ?? 0) && b.slot <= this.now() + COVER_SKEW_MS ? b.slot : undefined;
    // Its trigger looked there while this one waited; one that looked on here too goes on from its own.
    const cursor = this.waited.has(s.id) && b.cursor !== undefined ? { value: b.cursor } : undefined;
    if (slot !== undefined || cursor) port.put({ ...s, ...(slot !== undefined ? { lastScheduledAt: slot } : {}) }, cursor);
    const { mind } = b;
    if (mind) this.once(mind.id, () => this.takeMind(s, mind));
  }

  private takeMind(s: Sentinel, mind: CoverMind): void {
    const { chats } = this.deps.port;
    const till = this.now() + COVER_SKEW_MS;
    chats.setMind(s.id, mindWith(chats.mindOf(s.id), { ...mind, thoughts: mind.thoughts.filter((t) => t.at <= till) }));
    for (const said of mind.said) this.speakAs(s, said, undefined, mind.id);
  }

  private doLeft(id: string, l: CoverBack['left'][number]): void {
    try {
      if (this.deps.port.items().some((s) => s.id === id && !s.paused)) this.deps.port.start(id, l.by === 'schedule' ? 'schedule' : 'event', l.trigger);
    } catch {
      // Paused or deleted here meanwhile.
    }
  }

  /** What a factory that comes first left for this computer, while it is on: also a slot, as the clock here passed it. */
  private doHere(id: string, l: CoverBack['left'][number]): void {
    const s = this.deps.port.items().find((x) => x.id === id);
    const { slot } = l.trigger;
    if (s && slot !== undefined && slot > (s.lastScheduledAt ?? 0)) this.deps.port.put({ ...s, lastScheduledAt: slot });
    this.doLeft(id, l);
  }

  private async fetch(id: string, ids: readonly string[]): Promise<CoverPackageOf> {
    const { token, chunks } = z.object({ token: z.string().uuid(), chunks: z.number().int().min(1).max(1000) }).parse(await this.deps.call(id, 'sentinel.coverTake', [ids]));
    const parts: string[] = [];
    for (let n = 0; n < chunks; n++) parts.push(z.string().max(MOVE_CHUNK).parse(await this.deps.call(id, 'sentinel.coverChunk', [token, n])));
    return packageIn(JSON.parse(parts.join('')));
  }

  /** Runs that ended there, this computer's own from here: in its history by their time, with their files and numbers. One slot has one run. */
  private takeIn(pkg: CoverPackageOf, known: ReadonlySet<string>, place: string): Came[] {
    const { port } = this.deps;
    const till = this.now() + COVER_SKEW_MS;
    const mine = new Map(port.items().filter((s) => known.has(s.id)).map((s) => [s.id, s]));
    const fresh = [...pkg.runs]
      .sort((a, b) => a.run.startedAt - b.run.startedAt)
      .filter(({ run }) => mine.has(run.sentinelId) && !port.hasRun(run.id) && !port.runsOf(run.sentinelId).some((r) => r.state !== 'skipped' && sameWork(r, run)));
    for (const r of fresh) this.keepFiles(r);
    const runs = fresh.map((r) => this.asMine(r, place));
    if (runs.length) port.adopt(runs);
    const ids = new Set(runs.map((r) => r.id));
    for (const { id, numbers } of pkg.numbers) {
      if (!mine.has(id)) continue;
      for (const n of numbers) this.keepNumber(id, { ...n, lines: n.lines.filter((l) => l.at <= till) }, ids);
      port.numbersCame(id);
    }
    for (const { id, files } of pkg.files ?? []) if (mine.has(id)) for (const f of files) this.keepFile(id, f, till);
    for (const r of fresh) this.said.set(r.run.id, r.said);
    return runs.map((run) => ({ s: mine.get(run.sentinelId)!, run }));
  }

  /** What each run said, until its sentinel has said it here. */
  private readonly said = new Map<string, readonly CoverSaid[]>();

  /** A file a whale made or changed there, unless the one here is newer. */
  private keepFile(id: string, f: CoverFile, till: number): void {
    const { files } = this.deps.port;
    if (f.at <= till && (files.read(id, f.name)?.at ?? 0) <= f.at) files.write(id, f.name, new Uint8Array(Buffer.from(f.data, 'base64')));
  }

  private keepFiles({ run, files, documents }: CoverRun): void {
    const { folders } = this.deps.port;
    for (const [name, text] of Object.entries(files)) if (FILE.test(name)) folders.write(run.id, name, text);
    for (const [name, data] of Object.entries(documents)) if (safeFileName(name) === name) folders.writeDocument(run.id, name, new Uint8Array(Buffer.from(data, 'base64')));
  }

  /** A run as this computer keeps it (what means something only there never came: cover-model.ts RunHome): no time still to come, its report here, and a mark that says where it ran. */
  private asMine({ run, without }: CoverRun, place: string): RunSummary {
    const { folders } = this.deps.port;
    const now = this.now();
    const { slot, ...trigger } = run.trigger;
    const report = folders.read(run.id, 'report.md') === undefined ? undefined : folders.pathOf(run.id, 'report.md');
    const left = without.length ? ` · ${without.length === 1 ? 'a document' : `${without.length} documents`} stayed on ${place}: too big to bring` : '';
    return {
      ...run,
      trigger: { ...trigger, ...(slot !== undefined && slot <= now + COVER_SKEW_MS ? { slot } : {}) },
      startedAt: Math.min(run.startedAt, now),
      ...(run.endedAt !== undefined ? { endedAt: Math.min(run.endedAt, now) } : {}),
      headline: `${run.headline}${left}`,
      ...(report ? { report } : {}),
      on: { factory: place, ...(without.length ? { without } : {}) },
    };
  }

  private keepNumber(id: string, n: CoverNumbers, runs: ReadonlySet<string>): void {
    const { metricFiles } = this.deps.port;
    const key = (l: MetricLine): string => `${l.runId} ${l.at}`;
    const here = metricFiles.read(id, n.name);
    const known = new Set(here.map(key));
    const more = n.lines.filter((l) => runs.has(l.runId) && !known.has(key(l)));
    if (!more.length) return;
    if (n.meta) metricFiles.setMeta(id, n.name, n.meta);
    metricFiles.putAll(id, n.name, [...here, ...more]);
  }

  /**
   * Each sentinel, as after its own runs: failures in a row counted (and paused by them), its words in
   * its chat at the time they were said; after its last one (`lasts`) what it notices, and the ones that
   * run after it and had to wait for this computer.
   */
  private speakFor(came: readonly Came[], covered: ReadonlySet<string>, lasts: ReadonlySet<string>): void {
    const { port } = this.deps;
    for (const id of new Set(came.map((c) => c.s.id))) {
      const runs = came.filter((c) => c.s.id === id).map((c) => c.run).sort((a, b) => a.startedAt - b.startedAt);
      let s = port.items().find((x) => x.id === id);
      if (!s) continue;
      const spoken = new Set(runs.slice(-SPEAK).map((r) => r.id));
      let pausedAt: string | undefined;
      for (const run of runs) {
        const failures: number = failedOnModel(run) ? s.failures : run.state === 'failed' ? s.failures + 1 : run.state === 'done' || run.state === 'skipped' ? 0 : s.failures;
        const pausing: boolean = run.state === 'failed' && s.limits.pauseAfter > 0 && failures >= s.limits.pauseAfter && !s.paused;
        s = { ...s, failures, ...(pausing ? { paused: true, pausedWhy: `Paused after ${failures} failures in a row` } : {}) };
        if (pausing) pausedAt = run.id;
        if (spoken.has(run.id)) {
          for (const said of this.said.get(run.id) ?? []) this.speakAs(s, said, run.id, run.id);
          port.voice.ran(s, run, pausing, undefined, run.endedAt ?? run.waitingSince ?? run.startedAt);
        }
        this.said.delete(run.id);
      }
      const now = port.items().find((x) => x.id === id)!;
      if (now.failures !== s.failures || now.paused !== s.paused) port.put({ ...now, failures: s.failures, ...(s.paused && !now.paused ? { paused: true, pausedWhy: s.pausedWhy! } : {}) });
      const last = runs.at(-1)!;
      if (!lasts.has(last.id)) continue;
      if (last.state === 'done') port.voice.offerTile(s);
      port.voice.notices(s, port.runsOf(id).slice(-NOTICE_RUNS).reverse(), pausedAt !== undefined);
      if (!isLive(last.state)) port.follow(s, last, (x) => !covered.has(x));
    }
    if (came.length) port.tidy();
  }

  /** One thing it said there, in its chat at the time it did. */
  private speakAs(s: Sentinel, said: CoverSaid, runId: string | undefined, key: string): void {
    const { voice } = this.deps.port;
    const at = Math.min(said.at, this.now());
    try {
      if ('ask' in said) voice.asks(s, { text: said.ask, choices: said.choices, at, quiet: true, ...(runId ? { runId } : {}), ...(said.thought ? { thought: said.thought } : {}) });
      else if (runId) voice.tell(s, runId, said.tell, said.thought, at);
      else voice.thought(s, said.tell, said.thought ?? '', key, at);
    } catch {
      // More than one run may say, or a question without two answers: the report has it.
    }
  }

  /** One line for all of it, and a quiet one when nothing went wrong and nothing waits for you. */
  private tell(came: readonly Came[]): void {
    const said = came.filter(({ s, run }) => run.state === 'failed' || run.state === 'needs-you' || (run.state === 'done' && s.notify !== 'off'));
    if (!said.length) return;
    const failed = said.filter(({ run }) => run.state === 'failed');
    const waits = new Set(came.filter(({ s, run }) => run.state === 'needs-you' || this.deps.port.chats.askOf(s.id)?.runId === run.id).map(({ s }) => s.name));
    const names = [...new Set((failed.length ? failed : said).map(({ s }) => s.name))];
    const body = `${said.length === 1 ? '1 run' : `${said.length} runs`}${failed.length ? `, ${failed.length} failed` : ''}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}${waits.size ? `. ${[...waits].slice(0, 2).join(' and ')} ${waits.size === 1 ? 'waits' : 'wait'} for your answer` : ''}`;
    this.deps.notify({ kind: waits.size ? 'needsYou' : failed.length ? 'problems' : 'done', tag: 'sentinel', title: came.every(({ s }) => this.kept.given.includes(s.id)) ? `Your whales ran on ${this.view(this.kept.factory)?.name ?? 'the factory'}` : `Your whales went on while ${THIS_COMPUTER} was off`, body, key: `sentinel-cover:${said.at(-1)!.run.id}`, ...(failed.length || waits.size ? {} : { quiet: true }) });
  }

  // ---- shown and kept

  private view = (id: string): FactoryView | undefined => this.deps.factories().find((f) => f.id === id);

  private show(): void {
    this.deps.port.show(this.shown());
  }

  shown(): CoverView | undefined {
    const id = this.deps.factory();
    const ending = this.ending();
    if (!id) return ending && { factory: this.view(ending.factory)?.name ?? 'The factory', id: ending.factory, state: 'ending', ending: ending.words };
    const f = this.view(id);
    const base = { factory: f?.name ?? 'The factory', id, ...(this.kept.since !== undefined ? { since: this.kept.since } : {}), ...(ending ? { ending: ending.words } : {}) };
    const here = whatIsCovered(this.context()).waits;
    const waits = [...here, ...[...this.waitsThere].filter(([x]) => !here.some((w) => w.id === x)).map(([x, why]) => ({ id: x, why }))];
    const talk = this.deps.talk?.shown();
    const more = { ...(talk ? { talk } : {}), ...(waits.length ? { waits } : {}), ...(this.older !== undefined ? { older: true as const } : {}) };
    // Something of it may be running there, and changes things: it waits for the factory's word.
    const stuck = this.kept.gaveAt !== undefined && !this.heard && this.deps.port.items().some((s) => s.access !== 'look' && this.waits(s));
    const why = !this.deps.joined(id) ? 'You are not in that factory any more' : !f ? 'It can’t be reached now' : !f.online ? `${awayLine(f, THIS_COMPUTER)}${stuck ? '. What may change something waits until it can. Run Now works' : ''}` : (cantCover(f) ?? this.problem);
    if (why) return { ...base, state: 'cant', why, ...more };
    return { ...base, state: this.going.size || this.taking ? 'covering' : 'ready', ...more };
  }

  /** The factory that covered before and hasn't said yet what it did with sentinels that change something, in words. */
  private ending(): { readonly factory: string; readonly words: string } | undefined {
    const on = new Set(this.deps.port.items().filter((s) => !s.paused).map((s) => s.id));
    const b = this.kept.before.find((x) => this.stillHolds(x) && x.holds.some((h) => on.has(h)));
    if (!b) return undefined;
    const name = this.view(b.factory)?.name ?? 'The factory before';
    const n = b.holds.filter((h) => on.has(h)).length;
    const till = new Date(b.until).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
    return { factory: b.factory, words: `${name} may still run ${n === 1 ? '1 whale that changes something: it waits' : `${n} whales that change something: they wait`} here until ${name} has answered, or until ${till}. Run Now works` };
  }

  private keep(patch: Partial<CoverKept>): void {
    const next = { ...this.kept, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.kept)) return;
    this.kept = next;
    if (this.deps.file) writeJson(this.deps.file, next);
  }
}

/** How a Beluga answers a message it can't read (ipc/api.ts parseArgs). */
const UNREADABLE = /^Bad arguments for sentinel\.coverSay/;

/** The variables a script reads in its code, by name. */
function namedInCode(s: Sentinel): readonly string[] {
  try {
    return whaleNeeds(defOf(s)).variables;
  } catch {
    return [];
  }
}

/** What it works with, to go along. Never one whose name looks like a secret's (whale-files.ts). */
function workFiles(port: CoverPort, id: string): CoverFile[] {
  const work = port.files.list(id).filter((f) => f.work);
  if (work.reduce((n, f) => n + f.size, 0) > COVER_FILES_MAX) throw new Error('its files are too big to go along');
  return work.flatMap(({ name }) => ((f) => (f ? [{ name, at: f.at, data: Buffer.from(f.bytes).toString('base64') }] : []))(port.files.read(id, name))).sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** A number as an agent reads it: its last points, or its latest table, series or text when that is small. */
function numbersOf(m: MetricSeries): CoverNumbers[] {
  const { label, unit, better, kind, columnTypes } = m;
  const meta = { label, unit, better, kind, ...(columnTypes?.length ? { columnTypes } : {}) };
  if (kind === 'number') {
    const lines = m.points.slice(-COVER_LINES).map((p): MetricLine => ({ at: p.at, runId: p.runId, value: p.value }));
    return lines.length ? [{ name: m.name, meta, lines }] : [];
  }
  if (m.rowsAt === undefined || !m.rowsRunId) return [];
  const line: MetricLine = { at: m.rowsAt, runId: m.rowsRunId, ...(m.rows ? { rows: m.rows, columns: m.columns ?? [] } : m.series ? { series: m.series } : m.output ? { output: m.output } : {}) };
  return JSON.stringify(line).length <= NUMBER_MAX ? [{ name: m.name, meta, lines: [line] }] : [];
}

/** This computer's side, for the API and Sentinels (`held`). */
const all = new WeakMap<object, CoverHome>();
export const attachCoverHome = (session: object, c: CoverHome | undefined): void => void (c ? all.set(session, c) : all.delete(session));
export const coverHomeOf = (session: object): CoverHome | undefined => all.get(session);
