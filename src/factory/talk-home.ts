import { z } from 'zod';
import type { OutsideService } from '../core/outside/service.js';
import { type SlackForTalk, seenOf, stampOf, talkApps, talkKeys } from '../core/sentinel/cover-talk-keys.js';
import { type CoverTalk, type TalkHeard, type TalkKeys, type TalkSaid, talkHeardIn } from '../core/sentinel/cover-talk.js';
import { COVER_HOLD_MS, type TalkView } from '../core/sentinel/cover.js';
import type { RunSummary, Sentinel } from '../core/sentinel/model.js';
import { type OutsideAsk, OutsideRefusal } from '../core/sentinel/outside.js';
import { OutsideError } from '../core/outside/connector.js';
import { NOT_CONNECTED, SlackError } from '../core/slack/web.js';
import type { ReportBox } from '../core/slack/whales/report-box.js';
import type { WhaleSlack } from '../core/slack/whales/service.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { FactoryView } from '../shared/factory.js';
import { MEMBER_REFUSED } from './member-coverage.js';

/**
 * Your computer's side of a factory that posts and answers for your whales while your computers are off
 * (docs/factory.md, They answer from there too; BLG-1939). With each word of the cover (cover-home.ts)
 * it gives the connections, once you turned that on, and says how far they were read. When it is back it
 * takes what was said there before anything here listens: into the whales' own chats, marked with where
 * it was said. What the factory left, it does now, and answers in the same thread.
 *
 * All of it is another computer's word: only your own whales, only where you let them, and never as
 * typed by you (Sentinels.saidThere). A question from there has the rights of an outside message.
 */

const SEEN_KEPT = 500;
/** Left there longer ago than this, a question is no longer answered. */
const LEFT_OLD_MS = 7 * 24 * 60 * 60_000;
/** One word, its keys, and that what was said is here: more than that waits for the next. */
const ROUNDS = 4;

/** `text`: what is still to be posted for it. `going`: it is on its way out, so it may be there. */
const Left = z.object({ q: z.unknown(), request: z.string(), text: z.string().optional(), going: z.boolean().optional() });
const Kept = z.object({
  /** Factories that may have the keys, till they said that they are gone. */
  told: z.array(z.string()).catch([]),
  /** What was said there and is here. */
  seen: z.array(z.string()).catch([]),
  /** Of that, what the factory hasn't heard yet. */
  took: z.array(z.string()).catch([]),
  /** Questions it left for this computer, still to do. */
  left: z.array(Left).catch([]),
});
type Kept = z.infer<typeof Kept>;

export interface TalkHomeDeps {
  /** ~/.beluga/sentinel-talk.json; null: in memory (tests). */
  readonly file: string | null;
  readonly now: () => number;
  /** The factory that covers ('' none). */
  readonly factory: () => string;
  readonly factories: () => readonly FactoryView[];
  readonly joined: (id: string) => boolean;
  readonly call: (factory: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly computer: () => string;
  readonly whales: () => readonly Sentinel[];
  readonly outside: () => OutsideService | undefined;
  readonly slack: () => WhaleSlack | undefined;
  /** @Beluga here, with its bot token. */
  readonly slackApp: () => SlackForTalk | undefined;
  readonly reports: () => ReportBox | undefined;
  readonly tellable: (run: RunSummary) => string | undefined;
  readonly saidThere: (m: TalkSaid, place: string) => string | undefined;
  /** The pod's own list of messages taken. */
  readonly took: () => readonly string[];
  readonly tookThere: (keys: readonly string[]) => void;
  readonly has: (ask: Pick<OutsideAsk, 'app' | 'key'>) => boolean;
  readonly hear: (ask: OutsideAsk) => Promise<string | undefined>;
  /** What was said is on disk. → whether it is. */
  readonly flush: () => boolean;
  /** The cover waits for the factory's word (cover-home.ts). */
  readonly awaits: () => boolean;
  readonly log?: (line: string) => void;
}

export class TalkHome {
  private kept: Kept;
  private older: string | undefined;
  private github = false;
  /** The factory's last word was lost: what it posted isn't known. */
  private unsure = false;
  private posted: ReadonlySet<string> = new Set();
  private maybe: ReadonlySet<string> = new Set();
  private doing: Promise<void> | undefined;

  constructor(private readonly deps: TalkHomeDeps) {
    const read = deps.file ? Kept.safeParse(readJson(deps.file)) : undefined;
    this.kept = read?.success ? read.data : Kept.parse({});
  }

  /** The factory you let talk for your whales ('' none), on whichever computer you did. */
  private on = (): string => this.deps.outside()?.kept().talk?.factory ?? '';
  private view = (id: string): FactoryView | undefined => this.deps.factories().find((f) => f.id === id);

  /** Nothing is heard or posted here now: the factory may still talk, or hasn't said yet what it did. */
  holds = (): boolean => this.on() !== '' && this.on() === this.deps.factory() && this.deps.awaits();

  // ---- the switch

  /** You turned it on or off, on a screen. */
  async set(on: boolean, beat: () => Promise<void>): Promise<void> {
    const id = this.deps.factory();
    const outside = this.deps.outside();
    if (!outside) throw new Error('This needs the Beluga app on your own computer.');
    if (on && !id) throw new Error('Pick a factory for your whales first');
    outside.setTalk(on ? id : '');
    await beat();
    if (!on || this.older !== this.version(id)) return;
    outside.setTalk('');
    throw new Error(this.olderWords(id));
  }

  private version = (id: string): string => this.view(id)?.version ?? 'unknown';
  private olderWords = (id: string): string => `${this.view(id)?.name ?? 'The factory'} runs an older Beluga: an admin updates it first`;

  shown(): TalkView | undefined {
    const id = this.deps.factory();
    if (!id) return undefined;
    const { apps, keys } = this.keys();
    const on = this.on() === id;
    if (!apps.length && !on) return undefined;
    const ending = !on && this.kept.told.includes(id);
    return { on, apps, ...(on && this.older === this.version(id) ? { why: this.olderWords(id) } : {}), ...(on && this.github && keys.github ? { github: 'sign-in' as const } : {}), ...(ending ? { ending: true as const } : {}) };
  }

  private keys(): { readonly keys: TalkKeys; readonly apps: TalkView['apps'] } {
    const saved = this.deps.outside()?.kept();
    if (!saved) return { keys: { whales: [] }, apps: [] };
    const keys = talkKeys(saved, this.deps.whales(), this.deps.slackApp(), this.deps.slack()?.keeps());
    return { keys, apps: talkApps(keys) };
  }

  // ---- with each word of the cover

  /** After the factory heard that this computer is here (it is quiet from then on), or goes. */
  async sync(id: string): Promise<void> {
    const outside = this.deps.outside();
    const on = this.on() === id && id === this.deps.factory();
    if (!outside || (!on && !this.kept.told.includes(id))) return;
    // Till it answers, what it posted isn't known.
    this.unsure = true;
    try {
      const { keys } = this.keys();
      const stamp = stampOf(keys);
      // It may have them from the moment they go out.
      if (on && !this.kept.told.includes(id)) this.keep({ told: [...this.kept.told, id] });
      let give = false;
      for (let i = 0; i < ROUNDS; i++) {
        const took = this.kept.took.slice(0, 200);
        const saved = outside.kept();
        const seen = seenOf(saved);
        const msg: CoverTalk = { v: 1, computer: this.deps.computer(), on, at: saved.talk?.at ?? 0, ...(on ? { stamp, seen: { ...seen, taken: [...new Set([...seen.taken, ...this.deps.took().slice(-300)])].slice(-600) } } : {}), ...(give ? { keys } : {}), ...(took.length ? { took } : {}) };
        const heard = talkHeardIn(await this.deps.call(id, 'sentinel.coverTalk', [msg]));
        this.keep({ took: this.kept.took.filter((x) => !took.includes(x)) });
        this.older = undefined;
        this.unsure = false;
        this.github = heard.github !== undefined;
        this.take(heard, this.view(id)?.name ?? 'the factory');
        // Off, and nothing of it is left there.
        if (!on && !heard.said.length) return this.keep({ told: this.kept.told.filter((x) => x !== id) });
        if (!this.kept.took.length && (!heard.want || give)) return;
        give = on && heard.want;
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (/^Unknown method/.test(text) || text === MEMBER_REFUSED) {
        this.older = this.version(id);
        this.unsure = false;
        this.keep({ told: this.kept.told.filter((x) => x !== id) });
        return;
      }
      this.deps.log?.(`sentinel talk: ${text}`);
    }
  }

  /** Factories that had the keys and aren't to have them any more: told when they are there. */
  async tidy(): Promise<void> {
    for (const id of this.kept.told) {
      if (id === this.deps.factory()) continue;
      if (!this.deps.joined(id)) this.keep({ told: this.kept.told.filter((x) => x !== id) });
      else if (this.view(id)?.online) await this.sync(id);
    }
  }

  private take(heard: TalkHeard, place: string): void {
    const { deps } = this;
    this.posted = new Set([...this.posted, ...heard.posted]);
    this.maybe = new Set(heard.maybe);
    const mine = new Map(deps.whales().filter((w) => !w.friend && !w.askedBy && !w.from && !w.team).map((w) => [w.id, w]));
    const known = new Set(this.kept.seen);
    // Only a whale of yours, where you let it be.
    const fresh = heard.said.filter((m) => !known.has(m.id) && mine.get(m.whale)?.outside?.apps.includes(m.app));
    const left: Kept['left'] = [];
    for (const m of fresh) {
      const request = deps.saidThere(m, place);
      if (m.left && request && deps.now() - m.at < LEFT_OLD_MS && !deps.has(m)) left.push({ q: m, request });
    }
    // The connectors pass them all over; the pod still answers those that were left.
    const todo = new Set([...this.kept.left.flatMap((l) => ((q) => (q ? [keyOf(q)] : []))(saidIn(l.q))), ...left.map((l) => keyOf(l.q as TalkSaid))]);
    if (heard.seen) {
      deps.outside()?.readThere(heard.seen);
      // The other apps' connectors have their own list, above: one that was only read there may still come as left.
      deps.tookThere(heard.seen.taken.filter((k) => k.startsWith('slack:') && !todo.has(k)));
    }
    if (!heard.said.length) return;
    // On this disk first: only then the factory hears so, and lets go of it.
    if (!deps.flush()) return;
    this.keep({
      seen: [...this.kept.seen, ...fresh.map((m) => m.id)].slice(-SEEN_KEPT),
      took: [...new Set([...this.kept.took, ...heard.said.map((m) => m.id)])],
      left: [...this.kept.left, ...left],
    });
  }

  // ---- what is this computer's now

  /** Runs that came home: a report that didn't get to its channel goes there now (report-box.ts). */
  came(runs: readonly RunSummary[], away: (whale: string) => boolean): void {
    const [box, slack] = [this.deps.reports(), this.deps.slack()];
    if (!box || !slack) return;
    for (const run of runs) {
      if (run.state !== 'done' || this.posted.has(run.id) || !slack.reportsTo(run.sentinelId)) continue;
      const text = this.deps.tellable(run);
      if (text) box.add({ run: run.id, whale: run.sentinelId, at: run.endedAt ?? run.startedAt, text, elsewhere: true, ...(away(run.sentinelId) ? { away: true } : {}), ...(this.unsure || this.maybe.has(run.id) ? { maybe: true } : {}) });
    }
  }

  /** What may be heard and said here changed: the factory answered, or this computer goes. */
  changed(): void {
    this.deps.outside()?.refresh();
    this.deps.slack()?.changed();
    void this.deps.reports()?.look();
    if (!this.holds()) this.doing ??= this.doLeft().finally(() => (this.doing = undefined));
  }

  /** What the factory left for this computer, one after the other: answered in the thread it was asked in. */
  private async doLeft(): Promise<void> {
    for (const l of [...this.kept.left]) {
      if (this.holds()) return;
      const q = saidIn(l.q);
      const done = (): void => this.keep({ left: this.kept.left.filter((x) => x.request !== l.request) });
      // Closed while it went out: once too few, never twice.
      if (!q || l.going) {
        done();
        continue;
      }
      // Begun here before, and Beluga closed in the middle: it isn't done a second time, and they hear so.
      const text = l.text ?? (this.deps.has(q) ? 'I was interrupted while I looked at this. Ask me again.' : await this.deps
        .hear({
          app: q.app, key: q.key, whale: q.whale, text: q.text, who: q.who, owner: q.owner, shown: l.request,
          ...(q.where ? { where: q.where } : {}), ...(q.url ? { url: q.url } : {}), ...(q.thread ? { thread: q.thread } : {}),
          ...(q.doing ? { note: 'You started your own job for this already, where you were then, and its report is on its way here. Do not start it again: say so, or answer from the report when it is here.' } : {}),
        })
        .catch((err: unknown) => (err instanceof OutsideRefusal ? err.message : 'I couldn’t answer that. Ask me again.')));
      // Kept till it is out.
      if (text) this.keep({ left: this.kept.left.map((x) => (x.request === l.request ? { ...x, text, going: true } : x)) });
      try {
        if (text) await this.post(q, text);
        done();
      } catch (err) {
        this.deps.log?.(`sentinel talk: an answer didn't get out: ${err instanceof Error ? err.message : String(err)}`);
        // Surely not there: with the next look. One that may have arrived isn't sent again.
        if (!notSent(err)) done();
        else this.keep({ left: this.kept.left.map((x) => (x.request === l.request ? { ...x, going: false } : x)) });
      }
    }
  }

  private async post(q: TalkSaid, text: string): Promise<void> {
    if (q.app === 'slack') return this.deps.slack()?.answerThere(q.whale, q.to, text);
    const name = this.deps.whales().find((w) => w.id === q.whale)?.bot?.name;
    return this.deps.outside()?.answerThere(q.app, q.to, text, name);
  }

  private keep(patch: Partial<Kept>): void {
    this.kept = { ...this.kept, ...patch };
    if (this.deps.file) writeJson(this.deps.file, this.kept);
  }
}

const keyOf = (q: Pick<TalkSaid, 'app' | 'key'>): string => `${q.app}:${q.key}`;
/** The app said that it didn't take it now, or it isn't connected here yet. */
const notSent = (err: unknown): boolean => (err instanceof SlackError ? err.code === 'ratelimited' || err.code === NOT_CONNECTED : err instanceof OutsideError && err.later);
const saidIn = (raw: unknown): TalkSaid | undefined => talkHeardIn({ v: 1, want: false, said: [raw] }).said[0];

const all = new WeakMap<object, TalkHome>();
export const attachTalkHome = (session: object, t: TalkHome | undefined): void => void (t ? all.set(session, t) : all.delete(session));
export const talkHomeOf = (session: object): TalkHome | undefined => all.get(session);

/** What the switch does here (in the demo: a pretend one). */
export type TalkSwitch = (on: boolean) => Promise<void>;
const switches = new WeakMap<object, TalkSwitch>();
export const attachTalkSwitch = (session: object, set: TalkSwitch | undefined): void => void (set ? switches.set(session, set) : switches.delete(session));
export const talkSwitchOf = (session: object): TalkSwitch | undefined => switches.get(session);

/** Whether this computer keeps quiet for now. Until its cover is up, for a moment, by the switch alone. */
export const talkHolds = (session: object, factory: string | undefined): boolean => all.get(session)?.holds() ?? (Boolean(factory) && process.uptime() * 1_000 < COVER_HOLD_MS);
