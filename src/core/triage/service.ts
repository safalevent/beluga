import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { readNewest } from '../place-file.js';
import { writeJson } from '../../workspaces/store.js';
import { type NoticeEvent, mentionOf, placeName } from '../notify.js';
import { planById, planPrs, planTitle } from '../plans/model.js';
import { NO_SORTING, type Sorting } from '../../shared/sorting.js';
import type { Action, DomainState, LogItem, Store } from '../store.js';
import { rowHolders } from '../threads/holder.js';
import type { WorktreeEvent } from '../workspace-controller.js';
import { autoArchive } from './auto-archive.js';
import { autoSettle } from './auto-settle.js';
import { channelsOf, handSourceOf, lastLogAt, muteKeys, triageFacts } from './facts.js';
import type { TriageGuests } from './guests.js';
import { type ChatTriage, type TriageEvent, type TriagePlace, applyTriage, handRaisedOf, placeOf, settleRefusal, triageKey } from './model.js';
import { type AskingRun, askRefusal, askedAfter, canSettleNow } from './settle-asked.js';

/**
 * Runs each chat's category in the daemon: saves the records, serves triage.*, reacts to messages
 * and turns, and ends snoozes on time. A snooze is Remind Me Later (BLG-770), so it works with
 * `chatCategories` off too: a chat put off till later is watched, reminded and saved either way.
 * Everything else (settling, by you or by itself) is off with the setting: no change, and no file
 * or timer unless something is put off. What was saved stays, so turning it on again restores it.
 * On a factory the setting is each member's own (`members`): the records are always kept there, and
 * a chat settles or archives by itself only as its owner chose. Members its owner let in each have a
 * record of their own beside the owner's (guests.ts): the same rules, by their own settings, except
 * that theirs never archives the chat and never marks it as read (the unread count is everyone's).
 */

export interface MemberSorting {
  /** The member whose chat (or plan's home) this is; undefined: nobody's yet. */
  readonly ownerOf: (channel: string) => string | undefined;
  /** What settles and archives by itself for the owner of this chat (or plan's home). */
  readonly sortingOf: (channel: string) => Sorting;
  /** The members let in to each other's chats; left out: only owners sort. */
  readonly guests?: TriageGuests;
}

/** Whose record: a member let in to the chat, or undefined for the chat's owner (and you, on your own computer). */
type Who = string | undefined;

interface Book {
  readonly who: Who;
  readonly key: string;
}

export interface TriageServiceDeps {
  readonly store: Store;
  /** Where the records are saved (~/.beluga/triage.json). */
  readonly file: string;
  /** Raise a notification (a snooze ending by itself). */
  readonly notify: (event: NoticeEvent) => void;
  /** On a factory: ring one member's app only (their own reminder about another's chat). */
  readonly notifyMember?: (peer: string, event: NoticeEvent) => void;
  /** A workspace's saved chat, to seed when it was last active. */
  readonly history: (workspaceId: string) => readonly LogItem[];
  /** Worktree events (a merge into main here). */
  readonly onWorktree?: (listener: (event: WorktreeEvent) => void) => () => void;
  /** Clear these worktrees' Remind Me Later from before BLG-770 (`remindAt` on their record): it's carried in here. */
  readonly forgetReminders?: (ids: readonly string[]) => void;
  /** Archive a workspace quietly (a chat settled for `archiveSettledDays`); true when it did. */
  readonly archive?: (workspaceId: string) => Promise<boolean>;
  readonly now?: () => number;
  /** A factory: whose each chat is, and how that member sorts theirs. */
  readonly members?: MemberSorting;
}

const TICK_MAX_MS = 30_000;
const AUTO_SETTLE_MS = 60_000;
const SAVE_DELAY_MS = 1_000;
const FINAL: ReadonlySet<string> = new Set(['done', 'error', 'denied']);
const NOT_LET_IN = 'Only its owner and the members they let in can sort this chat.';
const OFF_MESSAGE = 'Chat categories are off. Turn them on in Settings.';

const Record_ = z.object({
  settled: z.object({ at: z.number(), why: z.enum(['you', 'pr_merged', 'merged_here', 'idle']), pr: z.number().optional() }).optional(),
  snoozed: z.object({ at: z.number(), until: z.number(), seen: z.array(z.string()) }).optional(),
  backAt: z.number().optional(),
  autoSettle: z.literal(false).optional(),
  settledPr: z.number().optional(),
  holdIdle: z.literal(true).optional(),
  lastAt: z.number().optional(),
  mergedHere: z.literal(true).optional(),
  shared: z.literal(true).optional(),
  muted: z.object({ at: z.number() }).optional(),
});

/** Longer than any screen offers Undo. */
const UNDO_KEPT_MS = 60_000;

interface Undoable {
  readonly change: number;
  readonly was: TriagePlace;
  /** The settle or the snooze it made: still that very one, or something else moved the chat. */
  readonly made: ChatTriage['settled'] | ChatTriage['snoozed'];
  readonly unread: Readonly<Record<string, number>>;
  readonly at: number;
}

/** What a change does to the unread counts: conversations read by it, or counts it brings back. */
interface UnreadChange {
  readonly read?: readonly string[];
  readonly unread?: Readonly<Record<string, number>>;
}

export class TriageService {
  private on = false;
  private prev: DomainState;
  private saved?: DomainState['triage'];
  private savedGuests?: DomainState['guestTriage'];
  private saveTimer?: NodeJS.Timeout;
  private tickTimer?: NodeJS.Timeout;
  /** Deleted conversations go once, at load, when the projects are known. */
  private pruned = false;
  private lastAuto = 0;
  private readonly offs: Array<() => void> = [];
  /** Beluga sends a prompt in your name now (the Continue after a usage limit): its message isn't yours. */
  private unprompted = false;
  /** Worktrees whose old Remind Me Later was carried in already (clearing it on their record publishes later). */
  private readonly carried = new Set<string>();
  /** Workspaces archived by themselves since the daemon started: each is tried once, so a refused archive doesn't repeat each minute. */
  private readonly archiving = new Set<string>();
  /** Chats whose agent asked to settle them when its run ends, by the record it is for (askedId). Never saved (see settle-asked.ts). */
  private readonly asked = new Map<string, Book & { readonly by: AskingRun }>();

  /** What each chat's last settle or snooze by hand changed, by the record it is in: what Undo puts back. Never saved. */
  private readonly undoable = new Map<string, Undoable>();
  private changes = 0;

  constructor(private readonly deps: TriageServiceDeps) {
    const { chats, guests } = this.load();
    for (const [key, record] of Object.entries(chats)) deps.store.dispatch({ type: 'triage_set', channel: key, record });
    for (const [member, records] of Object.entries(guests)) for (const [key, record] of Object.entries(records)) deps.store.dispatch({ type: 'triage_set', channel: key, record, member });
    this.prev = deps.store.getState();
    this.saved = this.prev.triage;
    this.savedGuests = this.prev.guestTriage;
    this.offs.push(deps.store.onAction((action) => this.onAction(action)));
    if (deps.onWorktree) this.offs.push(deps.onWorktree((event) => this.onWorktree(event)));
    if (this.wanted(this.prev)) this.enable();
    else this.watchLater();
    this.saveSoon();
  }

  stop(): void {
    for (const off of this.offs) off();
    this.save();
    this.halt();
  }

  /** → which change it was, for `undo`. */
  settle(channel: string): number {
    const { who, key } = this.bookOf(channel);
    const state = this.stateOf(who);
    const refusal = settleRefusal(state.triage[key], triageFacts(state, key), 'you');
    if (refusal) throw new Error(refusal);
    return this.undoably({ who, key }, () => this.apply(key, { kind: 'settle', at: this.now(), why: 'you' }, who, { read: channelsOf(state, key) }));
  }

  /** The chat's own agent asks, in the middle of its run: the chat settles when that run ends well. Throws why it can't. */
  settleAfterRun(channel: string, by: AskingRun): void {
    const key = this.keyOf(channel);
    const book = this.bookOf(channel, 'categories', this.deps.members?.guests?.turnOf(channel));
    const refusal = askRefusal(this.state(), book.key, channel, by);
    if (refusal) throw new Error(refusal);
    this.asked.set(askedId(book), { ...book, by });
  }

  unsettle(channel: string): void {
    const { who, key } = this.bookOf(channel);
    this.dropAsked(key, who);
    this.apply(key, { kind: 'unsettle' }, who);
  }

  /** Remind Me Later: quiet until then, and a reminder then. With the categories on or off. → which change it was, for `undo`. */
  snooze(channel: string, until: number): number {
    const { who, key } = this.bookOf(channel, 'any');
    const at = this.now();
    if (until <= at) throw new Error('Pick a time in the future.');
    this.dropAsked(key, who);
    const change = this.undoably({ who, key }, () => this.apply(key, { kind: 'snooze', at, until, seen: handSourceOf(this.state(), key).openIds }, who));
    this.arm();
    return change;
  }

  /** Show Again Now: the snooze ends early, with no reminder. */
  wake(channel: string): void {
    const { who, key } = this.bookOf(channel, 'any');
    this.apply(key, { kind: 'wake', at: this.now() }, who);
  }

  /** Mute (BLG-76): the chat's asks leave the card above the box and go quiet everywhere, until unmute. With the categories on or off. */
  mute(channel: string): void {
    const { who, keys } = this.mutes(channel);
    for (const key of keys) this.apply(key, { kind: 'mute', at: this.now() }, who);
  }

  unmute(channel: string): void {
    const { who, keys } = this.mutes(channel);
    // Its chat's finished plans keep a record of their own: a mute left there would hush their tasks, with nowhere to end it.
    const plans = this.state().plans.plans.filter((p) => keys.includes(p.home)).map((p) => `plan:${p.id}`);
    for (const key of new Set([...keys, ...plans])) this.apply(key, { kind: 'unmute' }, who);
  }

  private keysToMute(channel: string): readonly string[] {
    const keys = muteKeys(this.state(), channel);
    if (!keys.length) throw new Error("This conversation can't be muted. Turn off the card above the message box in Settings › Notifications.");
    return keys;
  }

  /**
   * Undo of a settle or a snooze (`change`: which one; unset: the last): the chat sits exactly where it did,
   * its unread count too. → false, and nothing changes, when something moved it since (a message, another choice).
   */
  undo(channel: string, change?: number): boolean {
    const { who, key } = this.bookOf(channel, 'any');
    const last = this.undoable.get(askedId({ who, key }));
    const now = this.recordsOf(who)[key];
    if (!last || (change !== undefined && change !== last.change) || (now?.settled ?? now?.snoozed) !== last.made) return false;
    this.undoable.delete(askedId({ who, key }));
    this.apply(key, { kind: 'restore', was: last.was }, who, { unread: last.unread });
    this.arm();
    return true;
  }

  /** Runs `act`, a settle or a snooze by hand, and keeps for a moment what Undo puts back. */
  private undoably({ who, key }: Book, act: () => void): number {
    const was = placeOf(this.recordsOf(who)[key]);
    const { unread } = this.state();
    act();
    const now = this.recordsOf(who)[key];
    const made = now?.settled ?? now?.snoozed;
    const at = this.now();
    for (const [id, old] of this.undoable) if (at - old.at > UNDO_KEPT_MS) this.undoable.delete(id);
    const left = this.state().unread;
    const cleared = Object.fromEntries(Object.entries(unread).filter(([c, n]) => n > 0 && left[c] === undefined));
    const change = ++this.changes;
    if (made) this.undoable.set(askedId({ who, key }), { change, was, made, unread: cleared, at });
    return change;
  }

  setAutoSettle(channel: string, on: boolean): void {
    const { who, key } = this.bookOf(channel);
    this.apply(key, { kind: 'auto_settle', on }, who);
  }

  /** Runs `send`, a prompt Beluga sends in your name by itself: its message doesn't end a snooze or a settle. Its turn still counts. */
  automatic<T>(send: () => T): T {
    this.unprompted = true;
    try {
      return send();
    } finally {
      this.unprompted = false;
    }
  }

  private onAction(action: Action): void {
    const prev = this.prev;
    const next = this.state();
    this.prev = next;
    if (this.wanted(next) !== this.on) {
      if (this.on) this.disable();
      else this.enable();
    } else this.react(action, prev);
    this.saveSoon();
  }

  private react(action: Action, prev: DomainState): void {
    switch (action.type) {
      case 'chat':
        return this.onChat(action);
      case 'agent_event':
        this.onRun(action, prev);
        this.settleAsked(action);
        if (FINAL.has(action.event)) this.settleWhatCan();
        return;
      case 'pr':
        return this.settleWhatCan();
      case 'approval_add':
        return this.handCheck(action.approval.channel, prev);
      case 'question_add':
        return this.handCheck(action.question.channel, prev);
      case 'plan_put':
        this.syncGuests();
        this.handCheck(`plan:${action.plan.id}`, prev);
        return this.settleWhatCan();
      case 'approval_remove': {
        const gone = prev.approvals.find((a) => a.id === action.id);
        // One that ran out of time was never answered.
        if (gone?.channel && !(gone.askedAt !== undefined && gone.timeoutMs !== undefined && gone.askedAt + gone.timeoutMs <= this.now())) this.answered(gone.channel);
        this.settleWhatCan();
        return;
      }
      case 'question_remove': {
        const gone = prev.questions.find((q) => q.qid === action.qid);
        if (gone?.channel && !action.unanswered) this.answered(gone.channel);
        this.settleWhatCan();
        return;
      }
      case 'projects':
        this.prune();
        this.carryOver();
        if (this.on) this.seed();
        return this.syncGuests();
      case 'askers':
        // A member's app linked: a reminder that waited for it.
        return this.wakeEnded();
      default:
        return;
    }
  }

  /** An answer brings the chat back for whoever gave it. To the other people sorting it, it's only news: what they put off stays. */
  private answered(channel: string): void {
    const at = this.now();
    const by = this.deps.members?.guests?.asker();
    for (const { who, key } of this.booksOf(channel)) {
      const theirs = by === undefined ? who === undefined : by === (who ?? this.deps.members?.ownerOf(this.homeOf(key)));
      if (who !== undefined || this.heard(key)) this.apply(key, { kind: theirs ? 'answer' : 'agent_text', at }, who);
    }
  }

  /** A merge into main here settles the chat, now or when it next can. A restored chat is back: un-settled, so it isn't archived again. */
  private onWorktree(event: WorktreeEvent): void {
    if (!this.on) return;
    if (event.kind === 'restored') {
      // An archive taken back: every record is as it was, a chat you had settled too.
      if (event.undo) return;
      this.archiving.delete(event.id);
      this.applyIn(`ws:${event.id}`, { kind: 'unsettle' });
    } else if (event.kind === 'merged') {
      // A thread's merge is a step of its chat's work: the chat settles on its own. For a member who sees only the thread, it's the whole work.
      const thread = rowHolders(this.state()).has(event.id);
      const books = this.booksOf(`ws:${event.id}`).filter((b) => !thread || b.key === `ws:${event.id}`);
      if (!books.length) return;
      for (const { who, key } of books) if (this.sortingIn(who, key).chatCategories && (who !== undefined || this.heard(key))) this.apply(key, { kind: 'merged_here' }, who);
      this.settleWhatCan();
    } else return;
    this.saveSoon();
  }

  /** Nothing settles by itself while the categories are off. */
  private settleWhatCan(): void {
    if (!this.on) return;
    const now = this.now();
    this.lastAuto = now;
    for (const who of this.everyone()) {
      const state = this.stateOf(who);
      const keyOf = (channel: string): string | undefined => {
        const key = triageKey(state, channel);
        return who === undefined || !key ? key : this.guestBook(who, key, channel)?.key;
      };
      for (const { key, why, pr } of autoSettle(state, now, (k) => this.sortingIn(who, k), keyOf)) {
        // Only the chats they were let in to, by the record that speaks for each.
        if (who === undefined || keyOf(key) === key) this.apply(key, { kind: 'settle', at: now, why, ...(pr !== undefined ? { pr } : {}) }, who);
      }
    }
    this.archiveWhatCan(now);
  }

  /** Chats their owner's record has settled for `archiveSettledDays` go to the archive, the same lossless one as the row's Archive. */
  private archiveWhatCan(now: number): void {
    const archive = this.deps.archive;
    if (!archive) return;
    for (const id of autoArchive(this.state(), now, this.sortingOf)) {
      if (this.archiving.has(id)) continue;
      this.archiving.add(id);
      void archive(id).catch(() => false);
    }
  }

  private onChat(action: Extract<Action, { type: 'chat' }>): void {
    for (const { who, key } of this.booksOf(action.channel ?? 'room')) this.hear(action, who, key);
  }

  /** What a message says to one person's record: their own, someone else's, or an agent's. */
  private hear(action: Extract<Action, { type: 'chat' }>, who: Who, key: string): void {
    const state = this.state();
    // An old message arriving again (a friend coming back) isn't news.
    if ((who === undefined && !this.heard(key)) || action.ts < (this.recordsOf(who)[key]?.lastAt ?? 0)) return;
    const self = state.self;
    // On a factory every message is from the factory: who wrote it is beside it, and only this record's person's is "yours".
    const mine = this.deps.members && action.by ? action.by.id === (who ?? this.deps.members.ownerOf(this.homeOf(key))) : who === undefined && action.from === (self?.peerId ?? state.selfId);
    const at = action.ts;
    if (action.byAgent) return this.apply(key, { kind: 'agent_text', at }, who);
    if (mine && this.unprompted) return;
    this.dropAsked(key, who);
    if (mine) return this.apply(key, { kind: 'own_message', at }, who);
    this.apply(key, { kind: self && mentionOf(self.name).test(action.text) ? 'mention' : 'person_message', at }, who);
  }

  /**
   * Remind Me Later from before BLG-770 lived on the worktree's record (`remindAt`): it becomes a
   * snooze here once, then it's cleared there. One whose time passed while Beluga was closed
   * reminds you on the next tick.
   */
  private carryOver(): void {
    const state = this.state();
    const old = state.projects.flatMap((p) => p.workspaces).filter((w) => w.remindAt !== undefined && !this.carried.has(w.id));
    if (!old.length) return;
    for (const ws of old) {
      this.carried.add(ws.id);
      const key = ws.archived ? undefined : triageKey(state, `ws:${ws.id}`);
      if (key && !this.state().triage[key]?.snoozed) this.apply(key, { kind: 'snooze', at: this.now(), until: ws.remindAt!, seen: handSourceOf(this.state(), key).openIds });
    }
    this.deps.forgetReminders?.(old.map((w) => w.id));
    this.arm();
  }

  private onRun(action: Extract<Action, { type: 'agent_event' }>, prev: DomainState): void {
    if (!action.channel) return;
    if (action.event === 'started' || action.event === 'queued') this.applyIn(action.channel, { kind: 'turn_start', at: action.ts });
    else if (FINAL.has(action.event)) this.applyIn(action.channel, { kind: 'turn_end', at: action.ts });
    this.handCheck(action.channel, prev);
  }

  /** The settle its agent asked for happens when that run ends. Not marked as read: its final answer is news. */
  private settleAsked(action: Extract<Action, { type: 'agent_event' }>): void {
    if (!action.channel) return;
    for (const { who, key } of this.booksOf(action.channel)) {
      const asked = this.asked.get(askedId({ who, key }));
      const then = asked ? askedAfter(asked.by, action.requestId, action.event) : 'keep';
      if (then === 'keep') continue;
      this.dropAsked(key, who);
      if (then === 'end' && canSettleNow(this.state(), key)) this.apply(key, { kind: 'settle', at: this.now(), why: 'you' }, who);
    }
  }

  /** A hand went up just now: it ends a settle (what was already up doesn't). A snooze waits for its time (BLG-74). */
  private handCheck(channel: string | undefined, prev: DomainState): void {
    if (!channel) return;
    const state = this.state();
    for (const { who, key } of this.booksOf(channel)) {
      const record = this.recordsOf(who)[key];
      if (record?.snoozed || !(this.on && record?.settled)) continue;
      if (handRaisedOf(record, handSourceOf(state, key)) && !handRaisedOf(record, handSourceOf(prev, key))) this.apply(key, { kind: 'hand_raised', at: this.now() }, who);
    }
  }

  private enable(): void {
    this.on = true;
    this.prune();
    this.seed();
    this.watchLater();
    this.settleWhatCan();
  }

  /**
   * Stored data stays, but what happened while it's off isn't watched (only chats put off till
   * later are): when each chat was last active is seeded again on the next enable, so an idle rule
   * never reads an old time.
   */
  private disable(): void {
    this.on = false;
    this.asked.clear();
    for (const [key, record] of Object.entries(this.state().triage)) {
      if (record.lastAt === undefined) continue;
      const { lastAt: _stale, ...rest } = record;
      this.set(key, rest);
    }
    this.arm();
  }

  /** What's put off till later: old reminders carried in, snoozes that ended while closed told, the next end watched. */
  private watchLater(): void {
    this.prune();
    this.carryOver();
    this.syncGuests();
    this.wakeEnded();
    this.arm();
  }

  /** The categories are on here. Always on a factory: whether they sort is each member's own choice. */
  private wanted(state: DomainState): boolean {
    return this.deps.members !== undefined || state.prefs.chatCategories;
  }

  /** What settles and archives by itself for a record: yours here, on a factory its owner's. */
  private readonly sortingOf = (key: string): Sorting => {
    const { members } = this.deps;
    if (!members) return this.state().prefs;
    return members.sortingOf(this.homeOf(key));
  };

  /** The same for one person's record. */
  private sortingIn(who: Who, key: string): Sorting {
    return who === undefined ? this.sortingOf(key) : (this.deps.members?.guests?.sortingFor(who) ?? NO_SORTING);
  }

  // ---- whose record (a factory's members, guests.ts)

  /**
   * A record for each member let in to a chat, from now on, and none for one who no longer is. Runs
   * when an access, a member, a chat or a plan changed (launch.ts, react), and before a member's own action.
   */
  syncGuests(): void {
    const { members } = this.deps;
    const guests = members?.guests;
    if (!members || !guests) return;
    const state = this.state();
    const people = guests.people();
    if (!people.size) return;
    /** Each member's records, and whether each speaks for its chat now. */
    const due = new Map<string, Map<string, boolean>>();
    for (const ws of state.projects.flatMap((p) => p.workspaces)) {
      const key = triageKey(state, `ws:${ws.id}`);
      if (!key) continue;
      const home = this.homeOf(key);
      const owner = members.ownerOf(home);
      for (const peer of people.get(ws.id) ?? []) {
        // The owner of the chat a thread works for has the chat's own record.
        if (peer === owner) continue;
        // Their app can't see what this one works for: there it stands on its own.
        const seen = home === `ws:${ws.id}` || guests.sees(peer, home.slice(3));
        // A plan's chat has a record beside the plan's (facts.ts muteKeys): without one of theirs, the owner's mute would be theirs.
        const theirs = due.get(peer) ?? new Map<string, boolean>();
        if (seen && !theirs.has(home)) theirs.set(home, false);
        due.set(peer, theirs.set(seen ? key : `ws:${ws.id}`, true));
      }
    }
    for (const [member, records] of Object.entries(state.guestTriage)) {
      for (const channel of Object.keys(records)) {
        const home = this.homeOf(channel);
        const there = people.get(home.slice(3));
        // Not here (yet), or put away while they're still let in: kept, as an owner's is.
        const owns = members.ownerOf(home) === member;
        if (due.get(member)?.has(channel) || !there || (there.includes(member) && !owns)) continue;
        // It's theirs now: how they sorted it goes on, not how the owner before them did.
        if (owns) this.deps.store.dispatch({ type: 'triage_set', channel, record: records[channel]! });
        this.deps.store.dispatch({ type: 'triage_set', channel, member });
      }
    }
    // Being let in is news: an idle rule counts from now.
    for (const [member, keys] of due) {
      for (const [channel, speaks] of keys) {
        const was = state.guestTriage[member]?.[channel];
        if (was && (!speaks || was.lastAt !== undefined)) continue;
        this.deps.store.dispatch({ type: 'triage_set', channel, member, record: { ...was, ...(speaks ? { lastAt: this.now() } : {}) } });
      }
    }
  }

  /** Whose records there are: the owners', and each member's who was let in somewhere. */
  private everyone(): readonly Who[] {
    return [undefined, ...Object.keys(this.state().guestTriage)];
  }

  private recordsOf(who: Who): DomainState['triage'] {
    const state = this.state();
    return who === undefined ? state.triage : (state.guestTriage[who] ?? {});
  }

  /** The state with this person's records as the ones the rules read. */
  private stateOf(who: Who): DomainState {
    const state = this.state();
    return who === undefined ? state : { ...state, triage: this.recordsOf(who) };
  }

  /** Every record a conversation has: its owner's, and each let-in member's. */
  private booksOf(channel: string): readonly Book[] {
    const state = this.state();
    const key = triageKey(state, channel);
    if (!key) return [];
    return [{ who: undefined, key }, ...Object.keys(state.guestTriage).flatMap((who) => this.guestBook(who, key, channel) ?? [])];
  }

  private guestBook(who: string, key: string, channel: string): Book | undefined {
    const theirs = this.recordsOf(who);
    const at = [key, channel].find((k) => theirs[k]);
    return at === undefined ? undefined : { who, key: at };
  }

  /** The record a member's own action is about: the owner's for its owner, else theirs. Throws for one who wasn't let in. */
  private bookOf(channel: string, needs: 'categories' | 'any' = 'categories', by = this.deps.members?.guests?.asker()): Book {
    const key = this.keyOf(channel, needs);
    const { members } = this.deps;
    if (!members?.guests || !by || by === members.ownerOf(this.homeOf(key))) return { who: undefined, key };
    this.syncGuests();
    const book = this.guestBook(by, key, channel);
    if (!book) throw new Error(NOT_LET_IN);
    return book;
  }

  /** Whose mute it is: a let-in member's own. Anyone else's is the chat's, as any member may mute it. */
  private mutes(channel: string): { readonly who: Who; readonly keys: readonly string[] } {
    const keys = this.keysToMute(channel);
    const by = this.deps.members?.guests?.asker();
    if (!by) return { who: undefined, keys };
    this.syncGuests();
    const book = this.booksOf(channel).find((b) => b.who === by);
    // A thread whose chat they can't see has one record of theirs, its own.
    return book ? { who: by, keys: keys.includes(book.key) ? keys : [book.key] } : { who: undefined, keys };
  }

  /** The settle an agent asked for goes when the person it was for puts the chat elsewhere. */
  private dropAsked(key: string, who: Who): void {
    this.asked.delete(askedId({ who, key }));
  }

  /** The conversation a record is for: a plan's is its home. */
  private homeOf(key: string): string {
    return (key.startsWith('plan:') ? planById(this.state().plans, key.slice(5))?.home : undefined) ?? key;
  }

  /** What reaches a chat's record while the categories are off: only what ends its snooze, or keeps it. */
  private heard(key: string): boolean {
    return this.on || this.state().triage[key]?.snoozed !== undefined;
  }

  private halt(): void {
    clearTimeout(this.tickTimer);
    clearTimeout(this.saveTimer);
    this.tickTimer = undefined;
    this.saveTimer = undefined;
  }

  private load(): { readonly chats: Readonly<Record<string, ChatTriage>>; readonly guests: DomainState['guestTriage'] } {
    let raw: unknown;
    try {
      raw = JSON.parse(readNewest(this.deps.file));
    } catch {
      return { chats: {}, guests: {} };
    }
    const { chats, guests } = (raw ?? {}) as { chats?: unknown; guests?: unknown };
    return { chats: recordsIn(chats), guests: this.deps.members?.guests ? Object.fromEntries(entriesOf(guests).map(([member, records]) => [member, recordsIn(records)])) : {} };
  }

  /** Records of chats that were deleted. A friend's chat may only be away, and an empty list means the projects aren't in yet. */
  private prune(): void {
    const state = this.state();
    if (this.pruned || !state.projects.length) return;
    this.pruned = true;
    const ids = new Set(state.projects.flatMap((p) => p.workspaces).map((w) => w.id));
    const known = (key: string): boolean => (key.startsWith('plan:') ? !state.plans.plans.length || planById(state.plans, key.slice(5)) !== undefined : ids.has(key.slice(3)));
    for (const [key, record] of Object.entries(state.triage)) if (!record.shared && !known(key)) this.deps.store.dispatch({ type: 'triage_set', channel: key });
    for (const [member, records] of Object.entries(state.guestTriage)) for (const key of Object.keys(records)) if (!known(key)) this.deps.store.dispatch({ type: 'triage_set', channel: key, member });
  }

  /**
   * When each chat without a time was last active: its last message, or when it was made. A worktree
   * Beluga didn't make has neither (createdAt 0), so its days count from now: 0 is never a time.
   */
  private seed(): void {
    const state = this.state();
    const seeds = new Map<string, number>();
    for (const ws of state.projects.flatMap((p) => p.workspaces)) {
      const key = triageKey(state, `ws:${ws.id}`);
      if (!key || state.triage[key]?.lastAt) continue;
      const at = Math.max(ws.createdAt, this.deps.history(ws.id).at(-1)?.ts ?? 0, lastLogAt(state.log, `ws:${ws.id}`) ?? 0);
      seeds.set(key, Math.max(at, seeds.get(key) ?? 0));
    }
    for (const [key, lastAt] of seeds) this.set(key, { ...state.triage[key], lastAt: lastAt || this.now() });
  }

  private tick(): void {
    this.tickTimer = undefined;
    this.syncGuests();
    this.wakeEnded();
    if (this.now() - this.lastAuto >= AUTO_SETTLE_MS) this.settleWhatCan();
    this.saveSoon();
    this.arm();
  }

  /**
   * The next look: when the next snooze ends, or sooner, so a Mac waking from sleep catches up.
   * With the categories off and nothing put off, there's nothing to look at: no timer.
   */
  private arm(): void {
    clearTimeout(this.tickTimer);
    this.tickTimer = undefined;
    const now = this.now();
    const ends = this.everyone().flatMap((who) => (this.reachable(who) ? Object.values(this.recordsOf(who)).flatMap((r) => r.snoozed?.until ?? []) : []));
    if (!this.on && !ends.length) return;
    const delay = Math.max(0, Math.min(TICK_MAX_MS, ...ends.map((until) => until - now)));
    this.tickTimer = setTimeout(() => this.tick(), delay);
    this.tickTimer.unref?.();
  }

  private wakeEnded(): void {
    const now = this.now();
    for (const who of this.everyone()) {
      if (!this.reachable(who)) continue;
      for (const [key, record] of Object.entries(this.recordsOf(who))) {
        if (!record.snoozed || record.snoozed.until > now) continue;
        this.apply(key, { kind: 'wake', at: now }, who);
        this.tell(key, record.snoozed.until, who);
      }
    }
  }

  /** A let-in member's reminder waits until their app is linked: nothing else here would tell them later. */
  private reachable(who: Who): boolean {
    return who === undefined || this.state().askers[who] === true;
  }

  /** The reminder: "Reminder: <name>", and what waits there. */
  private tell(key: string, until: number, who: Who): void {
    const state = this.state();
    const plan = key.startsWith('plan:') ? planById(state.plans, key.slice(5)) : undefined;
    const channel = plan?.home ?? key;
    const name = plan ? planTitle(plan) : placeName(state, channel);
    const event: NoticeEvent = { kind: state.prefs.notify.needsYou === false ? 'background' : 'needsYou', tag: 'woke', title: `Reminder: ${name}`, body: waitingWords(state, key), channel, key: `woke:${key}:${until}` };
    if (who === undefined) this.deps.notify(event);
    else this.deps.notifyMember?.(who, event);
  }

  private applyIn(channel: string, event: TriageEvent): void {
    for (const { who, key } of this.booksOf(channel)) if (who !== undefined || this.heard(key)) this.apply(key, event, who);
  }

  private apply(key: string, event: TriageEvent, who?: Who, counts: UnreadChange = {}): void {
    const was = this.recordsOf(who)[key];
    const next = applyTriage(was, event);
    if (who === undefined) this.set(key, next, counts);
    else if (next !== was) this.deps.store.dispatch({ type: 'triage_set', channel: key, record: next, member: who });
  }

  private set(key: string, record: ChatTriage, { read, unread }: UnreadChange = {}): void {
    const state = this.state();
    if (!read?.length && (record === state.triage[key] || (!state.triage[key] && !Object.keys(record).length))) return;
    const shared = state.shared.some((w) => `ws:${w.id}` === key);
    this.deps.store.dispatch({ type: 'triage_set', channel: key, record: shared ? { ...record, shared: true } : record, ...(read?.length ? { read } : {}), ...(unread && Object.keys(unread).length ? { unread } : {}) });
  }

  private queueSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  private saveSoon(): void {
    const { triage, guestTriage } = this.state();
    if (triage !== this.saved || guestTriage !== this.savedGuests) this.queueSave();
  }

  private save(): void {
    const { triage: chats, guestTriage: guests } = this.state();
    if (chats === this.saved && guests === this.savedGuests) return;
    writeJson(this.deps.file, { chats, ...(Object.keys(guests).length ? { guests } : {}) });
    this.saved = chats;
    this.savedGuests = guests;
  }

  /** The record that speaks for this chat, or why it can't be sorted. `any`: Remind Me Later, which needs no categories. */
  private keyOf(channel: string, needs: 'categories' | 'any' = 'categories'): string {
    if (!this.on && needs === 'categories') throw new Error(OFF_MESSAGE);
    const key = triageKey(this.state(), channel);
    if (!key) throw new Error('This chat has no category.');
    return key;
  }

  private state = (): DomainState => this.deps.store.getState();
  private now = (): number => this.deps.now?.() ?? Date.now();
}

const askedId = ({ who, key }: Book): string => `${who ?? ''} ${key}`;

const entriesOf = (value: unknown): Array<[string, unknown]> => (typeof value === 'object' && value !== null ? Object.entries(value) : []);

/** The saved records that can be read: one bad record doesn't cost the others. */
function recordsIn(saved: unknown): Record<string, ChatTriage> {
  const out: Record<string, ChatTriage> = {};
  for (const [key, value] of entriesOf(saved)) {
    const record = Record_.safeParse(value);
    if (record.success) out[key] = record.data as ChatTriage;
  }
  return out;
}

/** What a reminder says waits in a chat: a merge conflict, failing checks, news; or that you asked. */
export function waitingWords(state: Pick<DomainState, 'projects' | 'prefs' | 'plans' | 'board' | 'prs' | 'conflicts' | 'unread' | 'sentinel'>, key: string): string {
  const channels = channelsOf(state, key);
  const ids = channels.flatMap((c) => (c.startsWith('ws:') ? [c.slice(3)] : []));
  const plan = key.startsWith('plan:') ? planById(state.plans, key.slice(5)) : undefined;
  const prs = [...ids.map((id) => state.prs[id]), ...(plan ? planPrs(plan).map((x) => x.pr) : [])];
  const unread = channels.reduce((n, c) => n + (state.unread[c] ?? 0), 0);
  const waiting = [
    ids.some((id) => state.conflicts[id]?.length) ? 'A merge conflict to resolve' : '',
    prs.some((pr) => pr?.state === 'OPEN' && pr.checks === 'failing') ? 'Checks failed on its pull request' : '',
    unread ? `${unread} new message${unread === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  return waiting.join(' · ') || 'You asked to be reminded about it';
}
