import { mannerLines } from './personality.js';
import { runAsAsker } from '../client-context.js';
import { nextDayAt, timeText, wallTime } from './clock.js';
import { botChannel, botOf, isNewborn } from './bot.js';
import type { BotVoice } from './bot-voice.js';
import { givesWay } from './bot-tips.js';
import type { SentinelChats } from './chat.js';
import type { RunFolders } from './files.js';
import { ASK_HOLDS_MS, type Decision, type Failed, type MomentInput, PLAN_FULL, allowed, aboutMoments, doesLine, dueMoments, freeAt, metMoments, momentLine, momentOf, neverIdle, refused, thoughtBrief, undecided, withMoment, withThought, withoutMoment } from './mind.js';
import type { PlaceCare } from './place-care.js';
import { thoughtFields } from './minds.js';
import { type Late, type MetricSeries, type Mind, type Moment, type Run, type Sentinel, type Thinking, type Thinks, firstLine } from './model.js';
import type { ActiveRun, SentinelPlaces, SentinelRunner } from './runner.js';

/**
 * Gives a sentinel its minute to think (mind.ts has the rules): when a moment it set itself has come,
 * or it noticed something, its agent thinks in a conversation nobody sees, on its own model, and
 * decides once. A thought leaves no run and no chat behind: only what came of it, and the line why.
 */

/** A thought that isn't done by then is let go. */
const THINK_MINUTES = 6;
/** One that couldn't be finished (no model, no network) is tried again after this. */
const AGAIN_MS = 2 * 3_600_000;
/** Moments that come together start at most so many thoughts at once. */
const AT_ONCE = 3;
/** Loose ends one thought looks at again. */
const ENDS_AT_ONCE = 4;
const TALK_LINES = 12;
const RUN_LINES = 8;

/** A thought going on: a run nobody records, and what it decided. */
export interface GoingThought extends ActiveRun {
  readonly thinks: true;
  readonly how: 'tell' | 'suggest' | 'act';
  /** The failed run it thinks about. */
  readonly failed?: Failed;
  readonly late?: Late;
  /** It is for moments of its own, which stay set until it ends. */
  readonly set?: boolean;
  /** For a moment out of your chat with it. */
  readonly own?: boolean;
  /** You asked it something, and wait for the answer. */
  readonly waited?: true;
  decision?: Decision;
  moments: Moment[];
}

export interface ThinkerDeps {
  readonly now: () => number;
  /** Since when Beluga has been on without a gap: a moment before that was missed. */
  readonly awakeSince: () => number;
  readonly items: () => readonly Sentinel[];
  readonly chats: SentinelChats;
  readonly voice: BotVoice;
  readonly runner: () => SentinelRunner;
  readonly folders: Pick<RunFolders, 'remove'>;
  readonly places: () => SentinelPlaces | undefined;
  /** Its agent can think here (the app, with your agent on). */
  readonly able: () => boolean;
  /** This computer thinks for it: kept on several of yours, one does. */
  readonly here: (id: string) => boolean;
  /** It runs now. */
  readonly busy: (id: string) => boolean;
  readonly metrics: (id: string) => Readonly<Record<string, MetricSeries>>;
  /** Its last runs, one a line, newest first. */
  readonly runs: (s: Sentinel, most: number) => string;
  readonly numbers: (s: Sentinel) => string;
  /** What was said in its chat, oldest first. */
  readonly talk: (channel: string, most: number) => string;
  /** How much of your plan is used (percent; none: unknown). */
  readonly planUsed?: ((s: Sentinel) => number | undefined) | undefined;
  /** The time zone its days are in (none: this computer's). */
  readonly tz?: (id: string) => string | undefined;
  readonly clean: (id: string, text: string) => string;
  /** Do its own job now (`retryOf`: the failed run it tries again) → whether it runs. */
  readonly start: (id: string, thought: string, retryOf?: string) => boolean;
  /** It changes itself so that this run would have worked: at once, or once you tapped it (mend.ts). → whether it goes on (else the failure is still to tell). */
  readonly mend: (id: string, m: { readonly failed: Failed; readonly change: NonNullable<Decision['change']>; readonly say: string; readonly thought: string; readonly thoughtId: string }) => boolean;
  /** It said nothing of this failed run after all: Beluga's own words then. */
  readonly failedUntold: (id: string, runId: string) => void;
  readonly shows: (id: string, thinking: Thinking | undefined) => void;
  readonly newId: (prefix: string) => string;
  /** On a factory that covers for its members' computers (cover.ts): the copies are theirs, and think for them. They only look there. */
  readonly covers?: boolean;
  /** One shared with a friend, as its agent is told of it: what comes of a thought may reach them (none: it isn't shared). */
  readonly told?: (s: Sentinel) => Sentinel | undefined;
  /** On a factory: what looks after its work there, and where the end of a failed run it looked into goes (its owner reads it on their own computer). */
  readonly care?: PlaceCare;
  /** Its loose ends (pod.ts): those to look at again now, that it did, and what its agent is told of them. */
  readonly ends?: { readonly due: (id: string) => ReadonlyArray<{ readonly id: string; readonly title: string }>; readonly looked: (ids: readonly string[]) => void; readonly brief: (s: Sentinel) => readonly string[] };
  readonly lookedInto?: (runId: string, say?: string) => void;
}

/** What came of a question: words to say, its own job to do now, or that it takes more than looking. None: it was stopped. */
export type Asked = { readonly say: string } | { readonly run: true } | { readonly later: true } | undefined;

/** Why it thinks now: the line that is kept, and what its agent is told when that is more. */
interface About {
  readonly line: string;
  readonly brief?: string;
  readonly failed?: Failed;
  readonly late?: Late;
  /** Its moments this is for: they are done when it ends, so closing Beluga in the middle loses none. */
  readonly moments?: readonly string[];
  /** One of them came out of your chat with it. */
  readonly own?: boolean;
  /** The loose ends it looks at again. */
  readonly ends?: readonly string[];
}

export class Thinker {
  private readonly going = new Map<string, GoingThought>();
  /** Questions it was asked and thinks about now, beside its own thoughts. */
  private readonly asks = new Set<GoingThought>();
  private closed = false;

  constructor(private readonly deps: ThinkerDeps) {}

  /** The thought whose conversation this is. */
  at(channel: string): GoingThought | undefined {
    return [...this.going.values(), ...this.asks].find((g) => g.claude?.channel === channel);
  }

  /** How often it thinks: never one another device or a factory's member asked for (its owner isn't here to hear it). */
  pace(s: Sentinel): Thinks {
    return (s.askedBy && !this.deps.covers) || s.team || s.from || s.friend || isNewborn(s) ? 'off' : (botOf(s).thinks ?? 'off');
  }

  /** How full a plan counts that can't be read: yours has room; that of a member whose computer is off is left alone. */
  private get unknown(): number {
    return this.deps.covers ? 100 : 0;
  }

  /** Yours, and here to be thought for: whether or not it thinks by itself, a failed run of its is looked into. */
  private mine = (s: Sentinel): boolean => !((s.askedBy && !this.deps.covers && !this.deps.care) || s.team || s.from || isNewborn(s));

  private may(s: Sentinel, failed?: { readonly stopped: boolean }): boolean {
    return !this.closed && (!s.paused || failed?.stopped === true) && !s.away && (failed ? this.mine(s) : this.pace(s) !== 'off') && this.deps.able() && !this.going.has(s.id) && !this.deps.busy(s.id) && this.deps.here(s.id) && (this.deps.planUsed?.(s) ?? this.unknown) < PLAN_FULL;
  }

  /** It looks at whose moment has come. */
  tick(): void {
    const now = this.deps.now();
    for (const s of this.deps.items()) {
      if (!this.may(s)) continue;
      const had = this.deps.chats.mindOf(s.id);
      const mind = neverIdle(had, this.deps.newId('mo'), now, nextDayAt(now, 9, this.deps.tz?.(s.id)));
      if (mind !== had) this.deps.chats.setMind(s.id, mind);
      const due = this.holds(s, now) ? [] : dueMoments(mind, this.pace(s), now);
      // Nothing it set itself: what it keeps open and hasn't looked at for a while. A question that waits doesn't hold that back.
      const open = due.length || this.going.size >= AT_ONCE || freeAt(mind, this.pace(s), now) > now ? [] : (this.deps.ends?.due(s.id) ?? []).slice(0, ENDS_AT_ONCE);
      if (open.length) {
        void this.think(s, { line: `Look again: ${open.map((e) => e.title).join('; ')}`, brief: `It is time to look again at these loose ends of yours: ${open.map((e) => e.id).join(', ')}. Look whether each still holds. Settled: close it and say what you looked at. Changed: note what is new. The same as before: decide nothing, they know.`, ends: open.map((e) => e.id) });
        continue;
      }
      // After a night the whole pod has something to look at: a few at a time, the others on the next looks.
      if (!due.length || this.going.size >= AT_ONCE) continue;
      void this.think(s, { ...aboutMoments(due, now, this.deps.awakeSince(), this.deps.tz?.(s.id)), moments: due.map((m) => m.id), ...(due.some((m) => m.own) ? { own: true } : {}) });
    }
  }

  /** A question of its waits for you: it doesn't come with the next one yet. */
  private holds(s: Sentinel, now: number): boolean {
    const ask = this.deps.chats.askOf(s.id);
    return ask !== undefined && !givesWay(ask) && now - ask.at < ASK_HOLDS_MS;
  }

  /** It noticed something about itself: it thinks about it now, when it may. → whether it does. */
  about(s: Sentinel, what: string): boolean {
    const now = this.deps.now();
    if (!this.may(s) || this.holds(s, now) || freeAt(this.deps.chats.mindOf(s.id), this.pace(s), now) > now) return false;
    void this.think(s, { line: what, brief: `You noticed this about yourself: ${what}` });
    return true;
  }

  /** Its run failed: it finds out why, tries once more or tells you, when it may think now. → whether it does (else you're told as it is). */
  failed(s: Sentinel, f: Failed & { readonly step?: string | undefined; readonly why: string }): boolean {
    const now = this.deps.now();
    // One that doesn't think by itself does it for this, as often as a calm one would.
    const pace = this.pace(s) === 'off' ? 'calm' : this.pace(s);
    if (this.deps.covers || !this.may(s, { stopped: f.stopped === true }) || this.holds(s, now) || freeAt(this.deps.chats.mindOf(s.id), pace, now, true) > now) return false;
    this.deps.chats.owe(s.id, f.runId);
    void this.think(s, { line: `My run didn’t work: ${f.why}`, brief: `Your run ${f.runId} failed${f.step ? ` at “${f.step}”` : ''}: ${f.why}`, failed: { runId: f.runId, retried: f.retried, ...(f.stopped ? { stopped: true } : {}), ...(f.undone ? { undone: true } : {}) } });
    return true;
  }

  /** New numbers: a moment that waits for one of them may have come. */
  numbers(id: string): void {
    const mind = this.deps.chats.mindOf(id);
    const next = mind.moments.length ? metMoments(mind, this.deps.metrics(id), this.deps.now()) : mind;
    if (next !== mind) this.deps.chats.setMind(id, next);
  }

  /** It thinks right now. */
  thinking = (id: string): boolean => this.going.has(id);

  /** You asked it to think now: whenever it isn't at it already. */
  now(s: Sentinel): void {
    if (!this.deps.able()) throw new Error('Thinking needs the Beluga app with your agent on');
    if (s.from) throw new Error(`${botOf(s).name} lives on ${s.from.name}, and thinks there`);
    if (s.friend) throw new Error(`${botOf(s).name} thinks on ${s.friend.name}’s computer`);
    if (this.going.has(s.id)) throw new Error(`${botOf(s).name} is thinking already`);
    if (this.deps.busy(s.id)) throw new Error(`${botOf(s).name} is at work: ask again when it is done`);
    void this.think(s, { line: 'You asked me to think', brief: 'The user asked you to think now: how things are, and whether there is something for them.' });
  }

  drop(id: string, moment: string): void {
    this.deps.chats.setMind(id, withoutMoment(this.deps.chats.mindOf(id), moment));
  }

  /** Its agent sets it a moment (in its chat, or at the end of a run) → what the agent is told. */
  later(s: Sentinel, input: MomentInput, own = false): string {
    if (this.pace(s) === 'off') throw new Error('You don’t think by yourself: the user turns that on (About › On my mind)');
    const m: Moment = { ...this.moment(s.id, input), ...(own ? { own: true as const } : {}) };
    this.deps.chats.setMind(s.id, withMoment(this.deps.chats.mindOf(s.id), m));
    return `Set: ${momentLine(m, this.deps.metrics(s.id), this.deps.tz?.(s.id))}. You will think about it then.`;
  }

  private moment(id: string, input: MomentInput): Moment {
    return momentOf({ ...input, why: this.deps.clean(id, input.why) }, this.deps.newId('mo'), this.deps.metrics(id), this.deps.now(), (text) => wallTime(text, this.deps.tz?.(id)));
  }

  /** What a thought's agent decided (sentinel_conclude): kept until it ends. → what the agent is told. */
  decide(g: GoingThought, d: Decision): string {
    const no = refused(d, g.how, g.failed, g.waited);
    if (no) throw new Error(no);
    g.moments = (d.think_again ?? []).map((m) => this.moment(g.sentinel.id, m));
    g.decision = d;
    return 'Decided. End your turn now with one word.';
  }

  stop(): void {
    this.closed = true;
    for (const g of [...this.going.values(), ...this.asks]) g.abort.abort();
  }

  /** Its sentinel is gone, or paused: the thought is of no use. */
  letGo(id: string): void {
    this.going.get(id)?.abort.abort();
    for (const g of this.asks) if (g.sentinel.id === id) g.abort.abort();
  }

  /**
   * Someone who may (its owner) asked it something where its own chat isn't, and waits: it looks, and
   * answers. Also one that doesn't think by itself, and it counts as none of its own thoughts. Throws
   * when it couldn't be thought through.
   */
  async asked(s: Sentinel, question: string, signal: AbortSignal): Promise<Asked> {
    const { deps } = this;
    if (this.closed || signal.aborted) return undefined;
    const since = deps.now();
    const g = this.thought(s, { line: 'You asked me something' }, 'suggest', since, question);
    const stop = (): void => g.abort.abort();
    signal.addEventListener('abort', stop, { once: true });
    this.asks.add(g);
    let ended: Run | undefined;
    try {
      ended = await runAsAsker(undefined, () => deps.runner().execute(g, () => undefined));
    } finally {
      signal.removeEventListener('abort', stop);
      this.asks.delete(g);
      deps.folders.remove(g.run.id);
      for (const p of Object.values(g.places)) void deps.places()?.deleteChat?.(p.channel).catch(() => undefined);
    }
    if (this.closed || g.abort.signal.aborted) return undefined;
    if (this.pace(s) !== 'off') for (const m of g.moments) deps.chats.setMind(s.id, withMoment(deps.chats.mindOf(s.id), m));
    const d = g.decision;
    if (d?.decide === 'run') return { run: true };
    if (d?.decide === 'later') return { later: true };
    // One that answered in words instead of deciding has answered.
    const say = d ? [d.say?.trim() ?? '', ...(d.decide === 'ask' && d.answers?.length ? [d.answers.map((a) => `- ${a}`).join('\n')] : [])].join('\n\n').trim() : ended?.state === 'done' ? (ended.steps[0]?.output ?? '').trim() : '';
    if (!say) throw new Error(ended?.why ?? 'It ended without an answer');
    return { say: deps.clean(s.id, say) };
  }

  /** Its own computer is back: a thought going on stops, and is due again there. */
  giveBack(id: string): void {
    const g = this.going.get(id);
    if (!g || g.abort.signal.aborted) return;
    g.abort.abort();
    // Its own moments are still set: only what came some other way is set again.
    if (g.set) return;
    const at = this.deps.now();
    this.deps.chats.setMind(id, withMoment(this.deps.chats.mindOf(id), { id: this.deps.newId('mo'), why: firstLine(g.run.trigger.summary, 160), setAt: at, at }));
  }

  /** A thought about to go on: a run nobody records, that only looks unless it may act by itself. */
  private thought(s: Sentinel, about: About, how: GoingThought['how'], since: number, asked?: string): GoingThought {
    const { deps } = this;
    const id = deps.newId('th');
    // Its own thoughts have a choice of their own; what is chosen for its work isn't meant for them.
    const { minds: _minds, ...bot } = botOf(s);
    const sentinel: Sentinel = { ...s, bot, access: how === 'act' && !deps.covers && !s.friend ? s.access : 'look', steps: [{ id: 'think', kind: 'claude', name: 'Think', where: 'mac', prompt: 'Think now, then decide.', ...thoughtFields(botOf(s)) }], limits: { ...s.limits, minutes: THINK_MINUTES } };
    const run: Run = { id, sentinelId: s.id, by: 'schedule', trigger: { kind: 'manual', summary: firstLine(about.line, 200) }, state: 'running', startedAt: since, headline: '', steps: [{ id: 'think', state: 'waiting' }], tasks: [] };
    const g: GoingThought = { thinks: true, how, ...(about.failed ? { failed: about.failed } : {}), ...(about.late ? { late: about.late } : {}), ...(about.moments?.length ? { set: true } : {}), ...(about.own ? { own: true } : {}), moments: [], run, sentinel, abort: new AbortController(), deadline: since + THINK_MINUTES * 60_000, places: {}, ...(asked === undefined ? {} : { waited: true as const }), brief: this.brief(s, about, how, since, asked) };
    return g;
  }

  private async think(s: Sentinel, about: About): Promise<void> {
    const { deps } = this;
    const since = deps.now();
    const g = this.thought(s, about, botOf(s).initiative ?? 'suggest', since);
    const { id } = g.run;
    this.going.set(s.id, g);
    deps.shows(s.id, { since });
    let ended: Run | undefined;
    try {
      ended = await runAsAsker(undefined, () => deps.runner().execute(g, (r) => this.shown(s.id, since, r)));
    } catch {
      // Told below: a thought that couldn't be finished.
    }
    this.going.delete(s.id);
    this.lastShown.delete(s.id);
    deps.folders.remove(id);
    const now = deps.items().find((x) => x.id === s.id);
    if (!this.closed && now) {
      if (!g.abort.signal.aborted) {
        if (about.ends?.length) deps.ends?.looked(about.ends);
        if (about.moments?.length) deps.chats.setMind(s.id, about.moments.reduce(withoutMoment, deps.chats.mindOf(s.id)));
        this.came(now, g, about.line, ended);
      }
      // Paused in the middle of it: the failure is still told.
      else if (g.failed) deps.failedUntold(s.id, g.failed.runId);
    }
    if (!this.closed) deps.shows(s.id, undefined);
    // Nobody reads where it thought: what came of it is in its own chat.
    for (const p of Object.values(g.places)) await deps.places()?.deleteChat?.(p.channel).catch(() => undefined);
  }

  /** Where each thought going on was last said to be. */
  private readonly lastShown = new Map<string, string>();
  private shown(id: string, since: number, r: Run): void {
    const channel = r.steps[0]?.channel ?? r.channel;
    if (this.closed || !channel || this.lastShown.get(id) === channel) return;
    this.lastShown.set(id, channel);
    this.deps.shows(id, { since, channel });
  }

  /** What came of it: said, asked or done, with the thought that led there. */
  private came(s: Sentinel, g: GoingThought, about: string, ended: Run | undefined): void {
    const { deps } = this;
    const at = deps.now();
    const d = g.decision;
    const failed = !d && ended?.state !== 'done';
    const words = failed ? (g.failed ? 'I couldn’t find out why.' : 'I couldn’t finish this thought. I’ll come back to it.') : deps.clean(s.id, d?.thought ?? undecided(ended?.steps[0]?.output));
    const looked = ended?.steps[0]?.looked;
    let mind: Mind = withThought(deps.chats.mindOf(s.id), { id: g.run.id, at, about: firstLine(about, 200), words, did: failed ? 'failed' : d && d.decide !== 'later' ? d.decide : 'nothing', ms: at - g.run.startedAt, ...(looked?.length ? { looked } : {}), ...(g.late ? { late: g.late } : {}), ...(g.own ? { own: true as const } : {}) });
    // What it wants to look at next for that is from your chat too.
    for (const m of g.moments) mind = withMoment(mind, g.own ? { ...m, own: true } : m);
    if (failed && !g.failed) mind = withMoment(mind, { id: deps.newId('mo'), why: firstLine(about, 160), setAt: at, at: at + AGAIN_MS });
    deps.chats.setMind(s.id, mind);
    const ofRun = g.failed?.runId;
    // Paused while it thought: it keeps its thought to itself, but never that its run failed.
    if (!d || (s.paused && !g.failed?.stopped) || !allowed(g.how, g.failed).includes(d.decide)) return ofRun ? deps.failedUntold(s.id, ofRun) : undefined;
    const say = deps.clean(s.id, d.say ?? '').trim();
    if (ofRun) deps.lookedInto?.(ofRun, d.decide === 'run' ? undefined : say);
    // A second try that doesn't start leaves the first one's failure to tell; one that runs says how it went.
    if (d.decide === 'run') return deps.start(s.id, words, ofRun) || !ofRun ? undefined : deps.failedUntold(s.id, ofRun);
    if (d.decide === 'mend') return !g.failed || deps.mend(s.id, { failed: g.failed, change: d.change!, say, thought: words, thoughtId: g.run.id }) ? undefined : deps.failedUntold(s.id, g.failed.runId);
    try {
      if (d.decide === 'tell') deps.voice.thought(s, say, words, g.run.id, undefined, ofRun);
      else if (d.decide === 'ask') deps.voice.asks(s, { text: say, choices: (d.answers ?? []).map((a) => deps.clean(s.id, a)), thought: words, thoughtId: g.run.id, ...(ofRun ? { runId: ofRun } : {}) });
      if (ofRun) deps.chats.settles(s.id);
    } catch (err) {
      if (!ofRun) throw err;
      deps.failedUntold(s.id, ofRun);
    }
  }

  private brief(its: Sentinel, about: About, how: GoingThought['how'], now: number, asked?: string): string {
    const { deps } = this;
    const told = deps.told?.(its);
    const s = told ?? its;
    const mind = deps.chats.mindOf(s.id);
    const metrics = deps.metrics(s.id);
    const tz = deps.tz?.(s.id);
    return thoughtBrief({
      name: botOf(s).name,
      job: s.name,
      does: doesLine(s),
      about: about.brief ?? about.line,
      ...(asked === undefined ? {} : { asked }),
      how,
      ...(about.failed ? { failed: about.failed } : {}),
      ...(deps.care ? { place: deps.care.limits() } : {}),
      now: new Date(now).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }),
      runs: deps.runs(s, RUN_LINES),
      metrics: deps.numbers(s),
      // Your chat with it is yours: a shared one thinks without it.
      talk: told ? '' : deps.talk(botChannel(s.id), TALK_LINES),
      learned: s.learned ?? [],
      manner: mannerLines(botOf(s)),
      ends: deps.ends?.brief(its) ?? [],
      ahead: mind.moments.filter((m) => !about.moments?.includes(m.id)).map((m) => momentLine(m, metrics, tz)),
      thoughts: mind.thoughts.slice(-6).map((t) => `${timeText(t.at, tz)} (${t.did}): ${t.words}`),
    });
  }
}
