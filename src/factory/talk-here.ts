import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { OutsideService, type OutsideServiceDeps } from '../core/outside/service.js';
import { nothingSaved, repoKey } from '../core/outside/files.js';
import type { CoverTalk, TalkKeys, TalkSaid } from '../core/sentinel/cover-talk.js';
import { TALK_SAID_MAX, TALK_WORDS } from '../core/sentinel/cover-talk.js';
import { savedFrom, seenOf, stampOf } from '../core/sentinel/cover-talk-keys.js';
import { type Keeper, coversNow } from '../core/sentinel/cover.js';
import { PLAN_FULL } from '../core/sentinel/mind.js';
import type { RunSummary, Sentinel } from '../core/sentinel/model.js';
import { Outside, type OutsideAsk, OutsideRefusal } from '../core/sentinel/outside.js';
import type { TalkPort } from '../core/sentinel/sentinels.js';
import { type Kept, loadKept, secretsOf } from '../core/slack/whales/kept.js';
import { ReportBox } from '../core/slack/whales/report-box.js';
import { type SlackHere, WhaleSlack } from '../core/slack/whales/service.js';
import type { SocketLike } from '../core/slack/socket.js';
import type { SlackWeb } from '../core/slack/web.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import type { GhRunner } from '../workspaces/github.js';

/**
 * On a factory: the whales it covers post their reports and answer where their owner let them, while
 * that owner's computers are off (docs/factory.md, They answer from there too; BLG-1939). Each member's
 * connections are in a folder of their own under factory/cover, readable by the factory's user only, and
 * go with the switch, the member or their copies. The connectors are the ones your computer runs.
 *
 * Never from two places: a computer that says it is here stops all of it before that is answered
 * (cover-here.ts say). What wasn't answered by then is the computer's, and what was going out then
 * counts as said. All of it is kept until the computer has it.
 */

const Entry = z.object({
  id: z.string(), at: z.number(), app: z.enum(['slack', 'github', 'linear', 'discord', 'telegram']), key: z.string(), whale: z.string(), who: z.string(), owner: z.boolean(), text: z.string(),
  where: z.string().optional(), url: z.string().optional(), thread: z.string().optional(), to: z.unknown().optional(), answer: z.string().optional(), answeredAt: z.number().optional(), left: z.literal(true).optional(), doing: z.literal(true).optional(),
  /** The computer it was given to, to answer: no other one gets it for a while. */
  given: z.object({ to: z.string(), at: z.number() }).optional(),
});
const Book = z.object({
  peer: z.string(),
  on: z.boolean(),
  /** When their switch was last turned, as their computer said. */
  at: z.number(),
  stamp: z.string().optional(),
  computers: z.record(z.string(), z.object({ seen: z.number(), left: z.number().optional(), leased: z.boolean().optional() })),
  said: z.array(Entry).catch([]),
  /** The whales that are let somewhere, those without a copy here too. */
  whales: z.array(z.object({ id: z.string(), name: z.string(), job: z.string(), apps: z.array(z.string()), others: z.boolean() })).catch([]),
  slack: z.object({ team: z.string(), botUser: z.string(), postsAs: z.boolean(), me: z.object({ user: z.string(), name: z.string() }).optional() }).optional().catch(undefined),
});
type Book = z.infer<typeof Book>;
type Entry = z.infer<typeof Entry>;

export interface TalkHereDeps {
  /** factory/cover/talk; null: in memory (tests). */
  readonly dir: string | null;
  readonly now: () => number;
  /** Since when the factory is up. */
  readonly up: number;
  readonly port: () => TalkPort;
  /** This member's copies, and whether one runs here now. */
  readonly copies: (peer: string) => readonly Sentinel[];
  readonly runs: (id: string) => boolean;
  readonly member: (peer: string) => boolean;
  /** They are signed in here to the agent this whale thinks with. */
  readonly signedIn: (peer: string, id: string) => boolean;
  /** How much of their five-hour window is used (none: not known). */
  readonly planUsed: (peer: string, id: string) => number | undefined;
  readonly tz: (id: string) => string | undefined;
  /** gh on the member's own sign-in; undefined: they have none here. */
  readonly gh: (peer: string) => GhRunner | undefined;
  /** One answer with no tools, on the member's own sign-in. */
  readonly answer: (peer: string, system: string, prompt: string, signal: AbortSignal) => Promise<string>;
  /** Said in the whale's own chat, once its computer is back. */
  readonly tell: (id: string, text: string) => void;
  readonly fetch: OutsideServiceDeps['fetch'];
  readonly connect?: OutsideServiceDeps['connect'];
  readonly linearBase?: string;
  readonly web: (token: string) => SlackWeb;
  readonly slackConnect?: (url: string) => SocketLike;
  readonly log?: (line: string) => void;
}

/** A computer that took a question to answer has said so by then, or is gone. */
const GIVEN_MS = 10 * 60_000;

interface Asking {
  readonly entry: string;
  readonly stop: AbortController;
}

/** One member's part. */
class Member {
  readonly outside: OutsideService;
  readonly slack: WhaleSlack;
  readonly reports: ReportBox;
  private readonly pod: Outside;
  private readonly asking = new Map<string, Asking>();
  /** Which messages came since it last started: an answer to an older one is the computer's. */
  private open = new Set<string>();
  talking = false;

  constructor(
    private readonly deps: TalkHereDeps,
    private book: Book,
    private readonly dir: string | null,
  ) {
    const file = (name: string): string | null => (dir ? path.join(dir, name) : null);
    const { peer } = book;
    this.pod = new Outside({
      now: deps.now,
      ...(dir ? { file: path.join(dir, 'taken.json') } : {}),
      find: (id) => this.copy(id),
      show: (_s, a) => this.opened(a),
      // What it says to somebody else is kept as it goes out (posting).
      says: () => undefined,
      wait: (requestId) => this.waits(requestId),
      ask: (s, prompt, requestId) => this.asks(s, prompt, requestId),
      answer: (system, prompt, signal) => deps.answer(peer, system, prompt, signal),
      found: (s) => deps.port().found(s),
      secrets: (s) => deps.port().secrets(s.id),
    });
    this.outside = new OutsideService({
      file: file('outside.json'),
      now: deps.now,
      dispatch: () => undefined,
      whales: () => this.whales(),
      hear: (ask) => this.hear(ask),
      gh: (args) => deps.gh(peer)?.(args) ?? Promise.reject(new Error('not logged in to GitHub: gh auth login')),
      repoOf: async () => undefined,
      fetch: deps.fetch,
      ...(deps.connect ? { connect: deps.connect } : {}),
      ...(deps.linearBase ? { linearBase: deps.linearBase } : {}),
      holds: () => !this.talking,
      twice: () => true,
      posting: (a, text) => this.posting(a.app, a.key, text),
      ...(deps.log ? { log: deps.log } : {}),
    });
    this.slack = new WhaleSlack({
      file: file('slack.json'),
      slack: () => this.slackHere(),
      whales: { get: (id) => this.whales().find((w) => w.id === id), reach: () => undefined, hear: (ask) => this.hear(ask), took: (key) => this.pod.has('slack', key) },
      web: deps.web,
      apps: () => {
        throw new Error('No key for apps here');
      },
      picture: () => new Uint8Array(),
      dispatch: () => undefined,
      sendOwn: () => undefined,
      hearsHere: (id) => this.talking && deps.runs(id),
      holds: () => !this.talking,
      posting: (key, text) => this.posting('slack', key, text),
      tell: deps.tell,
      ...(deps.slackConnect ? { connect: deps.slackConnect } : {}),
      now: deps.now,
      log: deps.log ?? (() => undefined),
    });
    this.reports = new ReportBox({
      file: file('reports.json'),
      now: deps.now,
      post: (id, text, run) => this.slack.report(id, text, run),
      there: (id, run, since) => this.slack.reported(id, run, since),
      refused: (id, err) => this.slack.reportRefused(id, err),
      holds: () => !this.talking,
      tz: deps.tz,
      ...(deps.log ? { log: deps.log } : {}),
    });
  }

  get kept(): Book {
    return this.book;
  }

  change(patch: Partial<Book>): void {
    this.book = { ...this.book, ...patch };
    if (this.dir) writeJson(path.join(this.dir, 'book.json'), this.book);
  }

  secrets = (): string[] => [...this.outside.secretValues(), ...this.slack.secretValues(), ...(this.botToken ? [this.botToken] : [])];

  // ---- on and off

  look(): void {
    const { deps, book } = this;
    const go = book.on && book.stamp !== undefined && deps.member(book.peer) && coversNow('look', Object.values(book.computers) as Keeper[], deps.now(), deps.up) && deps.copies(book.peer).some((s) => deps.runs(s.id));
    if (!go) return this.quiet();
    if (!this.talking) {
      this.talking = true;
      this.open = new Set();
      this.outside.start();
      this.slack.start();
    } else {
      this.outside.refresh();
      this.slack.look();
    }
    void this.reports.look();
  }

  /** At once: nothing is heard any more, and nothing goes out that isn't on its way. */
  quiet(): void {
    if (!this.talking) return;
    this.talking = false;
    this.open = new Set();
    this.outside.stop();
    this.slack.stop();
    for (const a of this.asking.values()) a.stop.abort();
    this.pod.stop();
    this.reports.letGo();
  }

  /** The keys go, from the disk and from here. What was said stays until the computer has it. */
  dropKeys(): void {
    this.quiet();
    this.botToken = undefined;
    this.outside.use({ ...nothingSaved(), taken: this.outside.kept().taken, last: this.outside.kept().last });
    this.slack.use(loadKept(null));
    this.change({ stamp: undefined, slack: undefined, whales: [] });
    if (this.dir) for (const name of ['outside.json', 'slack.json', 'bot.json']) rmSync(path.join(this.dir, name), { force: true });
  }

  useKeys(keys: TalkKeys, stamp: string): void {
    const { slack } = keys;
    const at = this.deps.now();
    const kept: Kept = {
      ...loadKept(null),
      apps: Object.fromEntries((slack?.apps ?? []).map((a) => [a.id, { ...a, at, by: 'computer', team: slack!.team, step: 'on' as const, greeted: true }])),
      reports: Object.fromEntries((slack?.reports ?? []).map((r) => [r.whale, { at, channel: r.channel }])),
    };
    this.botToken = slack?.botToken;
    if (this.dir) writeJson(path.join(this.dir, 'bot.json'), { token: slack?.botToken });
    this.change({ stamp, whales: keys.whales, slack: slack && { team: slack.team, botUser: slack.botUser, postsAs: slack.postsAs, ...(slack.me ? { me: slack.me } : {}) } });
    this.outside.use(savedFrom(keys, this.outside.kept()));
    this.slack.use(kept);
  }

  private botToken: string | undefined;
  loadBot(): void {
    const read = this.dir ? z.object({ token: z.string().optional() }).safeParse(readJson(path.join(this.dir, 'bot.json'))) : undefined;
    this.botToken = read?.success ? read.data.token : undefined;
  }

  private slackHere(): SlackHere | undefined {
    const { slack } = this.book;
    if (!slack) return undefined;
    return { team: slack.team, botUser: slack.botUser, postsAs: slack.postsAs, ...(slack.me ? { me: slack.me } : {}), web: this.deps.web(this.botToken ?? 'none'), paused: () => false };
  }

  // ---- the whales

  /** A copy as its owner's own whale: what makes it a member's is the factory's matter. */
  private copy(id: string): Sentinel | undefined {
    const s = this.deps.copies(this.book.peer).find((x) => x.id === id);
    if (!s) return undefined;
    const { askedBy: _by, ...own } = s;
    return own;
  }

  /** All that are let somewhere: one with no copy here is known by its name, so that its message isn't another's. */
  private whales(): Sentinel[] {
    return this.book.whales.map((w) => this.copy(w.id) ?? ({ id: w.id, name: w.job, steps: [], bot: { name: w.name }, outside: { apps: w.apps, others: w.others } } as unknown as Sentinel));
  }

  // ---- a message

  private async hear(ask: OutsideAsk): Promise<string | undefined> {
    if (!this.talking) {
      // It was read here right before the computer came back, and that one was told so: it is the computer's to answer.
      if (!this.pod.has(ask.app, ask.key)) {
        this.pod.tookThere([`${ask.app}:${ask.key}`]);
        this.opened(ask);
      }
      return undefined;
    }
    if (this.copy(ask.whale) && this.deps.runs(ask.whale)) return this.pod.ask(ask);
    // Asleep, or one that needs the computer.
    if (this.pod.has(ask.app, ask.key)) return undefined;
    this.pod.tookThere([`${ask.app}:${ask.key}`]);
    if (!ask.owner) throw new OutsideRefusal(TALK_WORDS.others);
    this.opened(ask);
    return this.promise(ask.app, ask.key, TALK_WORDS.notHere);
  }

  private find = (app: string, key: string): Entry | undefined => this.book.said.find((e) => e.app === app && e.key === key);
  private edit(id: string, patch: Partial<Entry>): void {
    this.change({ said: this.book.said.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  }

  /** Written down before anything starts: until it is answered, it is the computer's to do. */
  private opened(a: OutsideAsk): void {
    const entry: Entry = {
      id: `q_${randomBytes(8).toString('hex')}`, at: this.deps.now(), app: a.app, key: a.key, whale: a.whale, who: a.who.slice(0, 200), owner: a.owner, text: a.text.slice(0, 4_000), left: true,
      ...(a.where ? { where: a.where.slice(0, 200) } : {}), ...(a.url ? { url: a.url.slice(0, 1_000) } : {}), ...(a.thread ? { thread: a.thread.slice(-12_000) } : {}), ...(a.to === undefined ? {} : { to: a.to }),
    };
    this.open.add(entry.id);
    // The oldest that is settled goes first when there are too many.
    const all = [...this.book.said, entry];
    const settled = all.find((e) => !e.left);
    this.change({ said: all.length > TALK_SAID_MAX ? all.filter((e) => e !== (settled ?? all[0])) : all });
  }

  /** The computer does it: said now, and still its to do. */
  private promise(app: string, key: string, words: string): string {
    this.promised.add(`${app}:${key}`);
    return words;
  }
  private readonly promised = new Set<string>();
  /** The whole answer, where what is posted leaves something out. */
  private readonly whole = new Map<string, string>();

  /** An answer goes out now. From here on it counts as said, whatever comes of the post: once too few, never twice. */
  private posting(app: string, key: string, text: string): boolean {
    if (!this.talking) return false;
    const e = this.find(app, key);
    // Nothing was asked of a whale ("which one do you mean?").
    if (!e) return true;
    if (!this.open.has(e.id)) return false;
    const stays = this.promised.delete(`${app}:${key}`);
    this.edit(e.id, { answer: (this.whole.get(e.id) ?? text).slice(0, 8_000), answeredAt: this.deps.now(), left: stays ? true : undefined });
    this.whole.delete(e.id);
    return true;
  }

  // ---- its owner asks

  private readonly answers = new Map<string, { readonly resolve: (text: string) => void; readonly reject: (err: Error) => void }>();
  private waits(requestId: string): Promise<string> {
    return new Promise((resolve, reject) => void this.answers.set(requestId, { resolve, reject }));
  }

  private asks(s: Sentinel, prompt: string, requestId: string): boolean {
    const to = this.answers.get(requestId);
    this.answers.delete(requestId);
    // The message this is for was written down right before.
    const e = this.book.said.at(-1);
    if (!to || !e || e.whale !== s.id) return false;
    void this.think(s.id, prompt, e).then(to.resolve, to.reject);
    return true;
  }

  private async think(id: string, prompt: string, e: Entry): Promise<string> {
    const { deps } = this;
    const { peer } = this.book;
    if (!deps.signedIn(peer, id)) return this.promise(e.app, e.key, TALK_WORDS.noSignIn);
    if ((deps.planUsed(peer, id) ?? 0) >= PLAN_FULL) return this.promise(e.app, e.key, TALK_WORDS.noPlan);
    const stop = new AbortController();
    this.asking.set(e.id, { entry: e.id, stop });
    try {
      const came = await deps.port().ask(id, prompt, e.id, stop.signal);
      if (came && 'doing' in came) this.edit(e.id, { doing: true });
      if (!came || 'doing' in came) throw new Error('Its computer is back');
      if ('later' in came) return this.promise(e.app, e.key, TALK_WORDS.takesMore);
      this.whole.set(e.id, came.say);
      return came.say;
    } catch (err) {
      if (stop.signal.aborted) throw err;
      deps.log?.(`talk: a question wasn't answered: ${err instanceof Error ? err.message : String(err)}`);
      return this.promise(e.app, e.key, TALK_WORDS.notDone);
    } finally {
      this.asking.delete(e.id);
    }
  }

  // ---- the computer

  heard(msg: CoverTalk): Record<string, unknown> {
    // Without a copy there is nothing to talk for: no keys then.
    const here = this.deps.copies(this.book.peer).length > 0;
    // Two computers of theirs: the later turn of the switch counts, whoever tells it.
    if (msg.at >= this.book.at && (msg.at !== this.book.at || msg.on !== this.book.on)) this.change({ at: msg.at, on: msg.on });
    if (msg.took?.length) {
      const gone = new Set(msg.took);
      this.change({ said: this.book.said.filter((e) => !gone.has(e.id)) });
    }
    if (!this.book.on) {
      if (this.book.stamp !== undefined || this.secrets().length) this.dropKeys();
    } else if (here && msg.on && msg.keys && stampOf(msg.keys) === msg.stamp) this.useKeys(msg.keys, msg.stamp);
    if (msg.seen && this.book.on) {
      this.outside.readThere(msg.seen);
      this.pod.tookThere(msg.seen.taken);
    }
    const saved = this.outside.kept();
    const seen = seenOf(saved);
    const now = this.deps.now();
    const its = (e: Entry): boolean => !e.left || e.given === undefined || e.given.to === msg.computer || now - e.given.at > GIVEN_MS;
    const given = this.book.said.filter(its).slice(0, TALK_SAID_MAX);
    const ids = new Set(given.filter((e) => e.left).map((e) => e.id));
    if (ids.size) this.change({ said: this.book.said.map((e) => (ids.has(e.id) ? { ...e, given: { to: msg.computer, at: now } } : e)) });
    const said: TalkSaid[] = given.map(({ given: _given, ...e }) => e);
    const { posted, maybe } = this.reports.sent();
    return {
      v: 1,
      want: here && this.book.on && msg.on && this.book.stamp !== msg.stamp,
      ...(saved.github && (!this.deps.gh(this.book.peer) || this.outside.notMyGh()) ? { github: 'sign-in' } : {}),
      said,
      seen: { ...seen, taken: [...new Set([...seen.taken, ...this.pod.took().slice(-300)])].slice(-600) },
      posted,
      maybe,
    };
  }

  report(run: RunSummary): void {
    // Only while it talks: a run that ends once the computer is back comes home, and is posted there.
    if (!this.talking || run.state !== 'done' || !this.slack.reportsTo(run.sentinelId)) return;
    const text = this.deps.port().tellable(run);
    if (!text) return;
    this.reports.add({ run: run.id, whale: run.sentinelId, at: run.endedAt ?? run.startedAt, text });
    void this.reports.look();
  }

  end(): void {
    this.quiet();
    this.reports.stop();
  }
}

export class TalkHere {
  private readonly members = new Map<string, Member>();

  constructor(private readonly deps: TalkHereDeps) {
    if (!deps.dir || !existsSync(deps.dir)) return;
    for (const name of readdirSync(deps.dir)) {
      const dir = path.join(deps.dir, name);
      const read = Book.safeParse(readJson(path.join(dir, 'book.json')));
      // Keys nobody knows the owner of any more.
      if (!read.success || this.dirOf(read.data.peer) !== dir) rmSync(dir, { recursive: true, force: true });
      else {
        const m = new Member(deps, read.data, dir);
        m.loadBot();
        this.members.set(read.data.peer, m);
      }
    }
  }

  private dirOf = (peer: string): string | null => (this.deps.dir ? path.join(this.deps.dir, createHash('sha256').update(peer).digest('hex').slice(0, 32)) : null);

  /** A computer of this member says it is here, or goes. Here: nothing of theirs talks from this moment on. */
  computer(peer: string, computer: string, state: 'here' | 'leaves', leased: boolean): void {
    const m = this.members.get(peer);
    if (!m) return void this.before.set(peer, { ...this.before.get(peer), [computer]: this.word(this.before.get(peer)?.[computer], state, leased) });
    m.change({ computers: { ...m.kept.computers, [computer]: this.word(m.kept.computers[computer], state, leased) } });
    m.look();
  }
  private word = (was: Keeper | undefined, state: 'here' | 'leaves', leased: boolean): Book['computers'][string] => ({ seen: this.deps.now(), ...(state === 'leaves' ? { left: was?.left ?? this.deps.now() } : {}), ...(leased ? { leased: true } : {}) });
  /** Computers heard of before their switch was. */
  private readonly before = new Map<string, Book['computers']>();

  /** What their computer says about talking (sentinel.coverTalk). */
  tell(peer: string, msg: CoverTalk): unknown {
    let m = this.members.get(peer);
    if (!m) {
      if (!msg.on || !this.deps.member(peer)) return { v: 1, want: false, said: [], posted: [], maybe: [] };
      m = new Member(this.deps, { peer, on: true, at: msg.at, computers: this.before.get(peer) ?? {}, said: [], whales: [] }, this.dirOf(peer));
      this.members.set(peer, m);
      m.change({});
    }
    const answer = m.heard(msg);
    m.look();
    // Off, and all of it home: only when it was turned off stays, while there are copies.
    return answer;
  }

  ran(peer: string, run: RunSummary): void {
    this.members.get(peer)?.report(run);
  }

  /** Each half minute, and when what a copy may do changed. */
  look(peer?: string): void {
    for (const [p, m] of [...this.members]) {
      if (peer !== undefined && p !== peer) continue;
      if (!this.deps.member(p)) this.forget(p);
      // Their last copy went (none of their computers came for long, or they gave them up).
      else if (!this.deps.copies(p).length && m.kept.stamp !== undefined) m.dropKeys();
      else m.look();
    }
  }

  /** They left, or were removed: nothing of theirs stays. */
  forget(peer: string): void {
    const m = this.members.get(peer);
    this.members.delete(peer);
    this.before.delete(peer);
    m?.end();
    const dir = this.dirOf(peer);
    if (dir) rmSync(dir, { recursive: true, force: true });
  }

  /** Every key here: masked wherever text leaves this computer. */
  secretValues = (): string[] => [...this.members.values()].flatMap((m) => m.secrets());
  talks = (peer: string): boolean => this.members.get(peer)?.talking ?? false;

  stop(): void {
    for (const m of this.members.values()) m.end();
  }
}
