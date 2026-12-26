import { z } from 'zod';
import type { Action, DomainState } from '../core/store.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { askedByOf } from '../shared/asked-by.js';
import { Access, type ItemRef, type Knock, maySee } from '../shared/factory.js';
import type { Project, Workspace } from '../workspaces/types.js';
import { MEMBER_REFUSED, type MemberSide } from './member-coverage.js';
import { mayActOn, sideOf } from './owner-rule.js';
import { fileRefuses } from './file-access.js';
import { veilOf } from './private-items.js';
import { NAMES_A_RUN, type OwnedSentinel, TEAM_MAY, sentinelRefuses, teamOf } from './sentinel-rule.js';

/**
 * Open, Claimed and Private on a factory (BLG-1523). Every chat and worktree made on a factory has an
 * owner: the member who asked for it (its `askedBy`, set from the link, never by the caller). It
 * starts Private (`startAccess`); the owner (or an admin) says whether people can see it (`claimed`)
 * and edit it (`open`), and lets people in. A plan follows the chat it lives in. Kept in
 * ~/.beluga/factory/access.json (0600).
 *
 * `memberRefuses` is the per-call check a member's call passes in the daemon (beside the computers'
 * table); `stateForMember` / `actionForMember` leave other members' private items out of what each
 * member's app is sent.
 */

/** Who owns what the factory's own terminal started: nobody of the members (admins change it). */
export const FACTORY_OWNER = '';

const Entry = z.object({
  access: Access,
  letIn: z.array(z.string().max(200)).max(100).default([]),
  /** Claimed by a member (an item the factory started, or handed over). */
  owner: z.string().max(200).optional(),
});
type Entry = z.infer<typeof Entry>;

const KnockRecord = z.object({ ws: z.string().max(200), from: z.string().max(200), name: z.string().max(120), at: z.number().int().nonnegative() });
type KnockRecord = z.infer<typeof KnockRecord>;

const AccessFile = z.object({
  v: z.literal(1),
  items: z.record(z.string(), Entry).default({}),
  knocks: z.array(KnockRecord).max(500).default([]),
  /** Board tasks a member claimed (issue id → peer id): the worktrees doing them start Claimed (BLG-1569). */
  tasks: z.record(z.string(), z.string().max(200)).default({}),
  /** Members' work made since then starts Private (BLG-1767). What was here before keeps the Open it had. */
  privateSince: z.number().int().nonnegative().optional(),
});

/** A board task as access reads it: the worktrees doing it. */
export interface TaskLike {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly worktrees: readonly string[];
  readonly assignee?: { readonly id?: string } | null;
}

/** What claiming a task changes on the board: its assignee. */
export interface BoardPort {
  readonly assign: (issueId: string, to: { readonly id: string; readonly name: string } | null) => void;
  /** A task done on a member's Mac moves as it does there (BLG-1537). */
  readonly setStatus?: (issueId: string, status: 'in_progress' | 'in_review' | 'done', pr?: string) => void;
}

/** An item as access sees it: its owner, its access and whom they let in. */
export interface OwnedItem {
  readonly owner: string;
  readonly access: Access;
  readonly letIn: readonly string[];
}

export class AccessError extends Error {}

/**
 * A chat a sentinel's run made here while this factory covers for its owner's computer (cover-here.ts):
 * on nobody's list, its owner's neither. What came of it goes home with the run, and the chat goes.
 */
export const coveredChat = (w: Pick<Workspace, 'kind' | 'askedBy'>): boolean => w.kind === 'chat' && askedByOf(w.askedBy)?.cover === true;

/** A worktree's id or a chat's (`chat-1a2b3c4d`): each one a call names is checked (BLG-1653). */
const WS_ID = /wt-[0-9a-f-]{12}|chat-[0-9a-f]{8}(?![0-9a-f])/g;

/** Every workspace (chat or worktree) in the state. */
const workspacesOf = (state: Pick<DomainState, 'projects'>): Workspace[] => state.projects.flatMap((p) => p.workspaces);

/** What access reads of a workspace. */
type ItemLike = Pick<Workspace, 'id' | 'askedBy' | 'chat'> & Partial<Pick<Workspace, 'createdAt' | 'thread' | 'fromSlack'>>;

/** The member who asked for a workspace, if one did. */
const askerOf = (w: Pick<Workspace, 'askedBy'>): string | undefined => {
  const by = askedByOf(w.askedBy);
  return by?.kind === 'member' ? by.id : undefined;
};

/** The plans in the state, each with the workspace it lives in. */
const plansOf = (state: DomainState): ReadonlyArray<{ readonly id: string; readonly home: string }> => (state as { plans?: { plans?: ReadonlyArray<{ id: string; home: string }> } }).plans?.plans ?? [];

export class AccessBook {
  private state: z.infer<typeof AccessFile>;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    const parsed = AccessFile.safeParse(readJson(file));
    this.state = parsed.success ? parsed.data : { v: 1, items: {}, knocks: [], tasks: {} };
    if (this.state.privateSince === undefined) {
      this.state = { ...this.state, privateSince: this.now() };
      this.save();
    }
  }

  /** The board's tasks (the factory's own board); none: no task claims. */
  issues: () => readonly TaskLike[] = () => [];

  /** A chat or worktree on this factory by its id, archived ones too (the service sets it). */
  find: (id: string) => Workspace | undefined = () => undefined;

  /** A sentinel here by its id or name, or by a run's id, and whose it is ('' the factory's own); undefined: none (the service sets it). */
  sentinelOf: (ref: string, by: 'sentinel' | 'run') => { readonly id: string; readonly owner: string; readonly ownersRun?: boolean } | undefined = () => undefined;
  /** Every sentinel here with its owner (the service sets it). */
  sentinels: () => ReadonlyArray<{ readonly id: string; readonly owner: string }> = () => [];

  /** A sentinel as its owner shares it: Private until they say otherwise. */
  ownedSentinel(ref: string, by: 'sentinel' | 'run' = 'sentinel'): OwnedSentinel | undefined {
    const s = this.sentinelOf(ref, by);
    return s && { ...s, access: this.state.items[s.id]?.access ?? 'private' };
  }

  /** Only its owner says who may do what: `private`, nobody else; `claimed`, the team sees its reports and numbers; `open`, unlocked, they may change it too (service.ts puts it on the factory's accounts first). */
  private setSentinel(by: string, ref: string, access: Access): OwnedItem {
    const s = this.sentinelOf(ref, 'sentinel');
    if (!s || (s.owner !== by && this.ownedSentinel(ref)?.access === 'private')) throw new AccessError(NOT_HERE);
    if (s.owner !== by) throw new AccessError('Only its owner locks or unlocks a whale, and decides who sees it');
    this.put(s.id, { access, letIn: [] });
    return { owner: by, access, letIn: [] };
  }

  /**
   * A workspace's owner, access and who's let in. A worktree a chat works in is part of that chat: it
   * has the chat's, also once the chat is archived or deleted, so private work never opens by itself.
   */
  owned(w: ItemLike): OwnedItem {
    return this.own(this.holderOf(w));
  }

  /** What stands for a workspace here: for a worktree a chat works in, that chat; else itself. */
  private holderOf(w: ItemLike): Omit<ItemLike, 'chat'> {
    if (!w.chat) return w;
    const chat = this.find(w.chat);
    if (chat) return chat;
    // Its chat is deleted: what was said of the chat still counts.
    return this.state.items[w.chat] ? { id: w.chat, ...(w.askedBy ? { askedBy: w.askedBy } : {}) } : w;
  }

  private own(w: Omit<ItemLike, 'chat'>): OwnedItem {
    // What a sentinel on the factory's accounts made: no member's work (no sign-in of anyone's fits it). Everyone's
    // while it's unlocked, else its owner's alone.
    const team = teamOf(askedByOf(w.askedBy)?.id);
    if (team) {
      const s = this.ownedSentinel(team.sentinel);
      return s?.access === 'open' ? { owner: FACTORY_OWNER, access: 'open', letIn: [] } : { owner: FACTORY_OWNER, access: 'private', letIn: [s?.owner ?? team.owner].filter(Boolean) };
    }
    const e = this.state.items[w.id];
    if (!e) {
      // Work started from a claimed task starts Claimed, its claimer's.
      const task = this.issues().find((i) => i.worktrees.includes(w.id) && this.state.tasks[i.id]);
      if (task) return { owner: this.state.tasks[task.id]!, access: 'claimed', letIn: [] };
    }
    const owner = e?.owner ?? askerOf(w) ?? FACTORY_OWNER;
    if (e) return { owner, access: e.access, letIn: e.letIn };
    // What a member's sentinel made there (its chats, its worktrees) is theirs alone until they open it.
    if (askedByOf(w.askedBy)?.sentinel) return { owner, access: 'private', letIn: [] };
    return { owner, ...this.startAccess(w, owner) };
  }

  /**
   * What an item nobody said anything about has: a member's is Private. Open stays for what was made
   * before that rule, for the factory's own work (nobody would see it), and for a Slack thread's chat
   * (the people in that thread read and answer it there). A thread has what the chat that started it has.
   */
  private startAccess(w: Omit<ItemLike, 'chat'>, owner: string): Pick<OwnedItem, 'access' | 'letIn'> {
    // What a sentinel's chat started is as private as that chat, whoever it says asked for it.
    const from = w.thread ? this.find(w.thread.parent.replace(/^ws:/, '')) : undefined;
    if (from && from.id !== w.id && this.sentinelsOwn(from)) {
      const its = this.owned(from);
      return { access: its.access, letIn: its.owner ? [...its.letIn, its.owner] : its.letIn };
    }
    const old = w.createdAt === undefined || w.createdAt < (this.state.privateSince ?? 0);
    if (old || owner === FACTORY_OWNER || w.fromSlack) return { access: 'open', letIn: [] };
    const parent = w.thread ? this.find(w.thread.parent.replace(/^ws:/, '')) : undefined;
    if (parent && parent.id !== w.id) {
      const theirs = this.owned(parent);
      // Its starter sees what the chat's owner sees, whoever that is.
      return { access: theirs.access, letIn: [...new Set([...theirs.letIn, ...(theirs.owner && theirs.owner !== owner ? [theirs.owner] : [])])] };
    }
    return { access: 'private', letIn: [] };
  }

  /** Which workspace an item is: a chat or worktree is one; a plan lives in one. */
  wsOf(state: DomainState, item: ItemRef): string | undefined {
    if (item.kind === 'chat' || item.kind === 'worktree') return item.id;
    if (item.kind === 'plan') return plansOf(state).find((p) => p.id === item.id)?.home.replace(/^ws:/, '');
    return undefined;
  }

  /** What an item's access is kept on: the workspace it is, or the chat a worktree works for. */
  private workspace(state: DomainState, item: ItemRef): Omit<ItemLike, 'chat'> {
    const id = this.wsOf(state, item);
    const w = id ? workspacesOf(state).find((x) => x.id === id) : undefined;
    if (!w) throw new AccessError('That isn’t on this factory');
    return this.holderOf(w);
  }

  /** The owner or an admin sets an item's access, and whom they let in. */
  set(state: DomainState, by: string, admin: boolean, item: ItemRef, access: Access, letIn?: readonly string[]): OwnedItem {
    if (item.kind === 'sentinel') return this.setSentinel(by, item.id, access);
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (!admin && o.owner !== by) throw new AccessError('Only its owner or an admin can change who may work on it');
    this.put(w.id, { access, letIn: [...(letIn ?? o.letIn)].slice(0, 100), ...(this.state.items[w.id]?.owner ? { owner: this.state.items[w.id]!.owner } : {}) });
    return this.owned(w);
  }

  /** A member knocks on a claimed or private item: its owner is asked. */
  knock(state: DomainState, by: string, name: string, item: ItemRef): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (o.owner === by || o.letIn.includes(by)) return;
    if (o.access === 'private' && !maySee(o, by)) throw new AccessError('That isn’t on this factory');
    const rest = this.state.knocks.filter((k) => !(k.ws === w.id && k.from === by));
    this.state = { ...this.state, knocks: [...rest, { ws: w.id, from: by, name, at: this.now() }].slice(-500) };
    this.save();
  }

  /** The owner (or an admin) answers a knock: let them in, or not. */
  answer(state: DomainState, by: string, admin: boolean, item: ItemRef, who: string, allow: boolean): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (!admin && o.owner !== by) throw new AccessError('Only its owner or an admin answers that');
    this.state = { ...this.state, knocks: this.state.knocks.filter((k) => !(k.ws === w.id && k.from === who)) };
    if (allow && !o.letIn.includes(who)) this.put(w.id, { ...this.entry(w.id, o), letIn: [...o.letIn, who].slice(-100) });
    else this.save();
  }

  /** A member claims an item: theirs to work on, others watch and knock. One owned by someone else: only an admin moves it. */
  claim(state: DomainState, by: string, admin: boolean, item: ItemRef): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (o.owner !== FACTORY_OWNER && o.owner !== by && !admin) throw new AccessError('Someone else owns that: knock to work on it');
    this.put(w.id, { ...this.entry(w.id, o), access: 'claimed', owner: by });
  }

  /** A member claims a board task (by key): it's assigned to them, and its worktrees start Claimed. */
  claimTask(board: BoardPort, by: { readonly peer: string; readonly name: string }, admin: boolean, key: string): void {
    const task = this.issues().find((i) => i.key === key);
    if (!task) throw new AccessError('That task isn’t on this factory’s board');
    const holder = this.state.tasks[task.id] ?? task.assignee?.id;
    if (holder && holder !== by.peer && !admin) throw new AccessError('Someone else has that task: ask them, or an admin');
    board.assign(task.id, { id: by.peer, name: by.name });
    this.state = { ...this.state, tasks: { ...this.state.tasks, [task.id]: by.peer } };
    this.save();
  }

  /** Give a claimed task back: nobody's, and its work open again. */
  releaseTask(board: BoardPort, by: string, admin: boolean, key: string): void {
    const task = this.issues().find((i) => i.key === key);
    if (!task) throw new AccessError('That task isn’t on this factory’s board');
    if (!admin && this.state.tasks[task.id] !== by) throw new AccessError('Only whoever took it or an admin can give it back');
    board.assign(task.id, null);
    const { [task.id]: _gone, ...tasks } = this.state.tasks;
    this.state = { ...this.state, tasks };
    this.save();
  }

  /** Who claimed each task (issue id → peer id). */
  claimedTasks(): Readonly<Record<string, string>> {
    return this.state.tasks;
  }

  /** Give a claimed item back: open to everyone again. */
  release(state: DomainState, by: string, admin: boolean, item: ItemRef): void {
    const w = this.workspace(state, item);
    const o = this.owned(w);
    if (!admin && o.owner !== by) throw new AccessError('Only its owner or an admin can give it back');
    this.put(w.id, { ...this.entry(w.id, o), access: 'open' });
  }

  /** The knocks waiting on items `peer` owns (an admin: all). */
  knocks(state: DomainState, peer: string | undefined, admin: boolean): Knock[] {
    const owners = new Map(workspacesOf(state).map((w) => [w.id, this.owned(w).owner]));
    return this.state.knocks.filter((k) => admin || owners.get(k.ws) === peer).map((k) => ({ item: { kind: 'chat' as const, id: k.ws }, from: k.from, at: k.at }));
  }

  /** Every sentinel that isn't `peer`'s: a shared one goes to the team only as `sentinel.syncList` tells it. */
  othersSentinels(peer: string): Set<string> {
    return new Set(this.sentinels().filter((s) => s.owner !== peer).map((s) => s.id));
  }

  /**
   * What even an admin isn't shown: other members' sentinels, and the chats and worktrees their runs
   * made, which hold what the sentinels were told. An admin pauses or deletes a sentinel by its row.
   */
  hiddenFromAdmin(state: DomainState, peer: string): Set<string> {
    const hidden = new Set(this.othersSentinels(peer));
    for (const w of workspacesOf(state)) if (coveredChat(w) || (this.sentinelsOwn(w) && !maySee(this.owned(w), peer))) hidden.add(w.id);
    return hidden;
  }

  /** Whether a member's sentinel made it, or a chat of one started it. */
  sentinelsOwn = (w: ItemLike): boolean => {
    const at = this.holderOf(w);
    if (askedByOf(at.askedBy)?.sentinel) return true;
    const parent = at.thread ? this.find(at.thread.parent.replace(/^ws:/, '')) : undefined;
    return parent !== undefined && parent.id !== at.id && this.sentinelsOwn(parent);
  };

  /** A sentinel handed to someone else starts Private again. */
  forgetSentinel(id: string): void {
    const { [id]: _gone, ...items } = this.state.items;
    this.state = { ...this.state, items };
    this.save();
  }

  /** Workspace, plan and sentinel ids `peer` may not see (others' private items). */
  hiddenFrom(state: DomainState, peer: string): Set<string> {
    const hidden = new Set(this.othersSentinels(peer));
    for (const id of workspacesOf(state).filter((w) => coveredChat(w) || !maySee(this.owned(w), peer)).map((w) => w.id)) hidden.add(id);
    for (const p of plansOf(state)) if (hidden.has(p.home.replace(/^ws:/, ''))) hidden.add(p.id);
    return hidden;
  }

  /**
   * A member left or was removed (BLG-1542): every item of theirs goes to `to` (an admin), a Private
   * one becomes Claimed; they are no longer let in anywhere, their knocks go, and tasks they claimed
   * go to `to` too. Answers the items moved.
   */
  handOver(state: DomainState, from: string, to: string): string[] {
    const moved: string[] = [];
    const items = { ...this.state.items };
    for (const w of workspacesOf(state)) {
      if (teamOf(askedByOf(this.holderOf(w).askedBy)?.id)) continue;
      const o = this.owned(w);
      const key = this.holderOf(w).id;
      const letIn = o.letIn.filter((p) => p !== from);
      if (o.owner === from) {
        items[key] = { access: o.access === 'private' ? 'claimed' : o.access, letIn, owner: to };
        moved.push(w.id);
      } else if (letIn.length !== o.letIn.length) items[key] = { ...this.entry(key, o), letIn };
    }
    const tasks = Object.fromEntries(Object.entries(this.state.tasks).map(([id, holder]) => [id, holder === from ? to : holder]));
    this.state = { ...this.state, items, tasks, knocks: this.state.knocks.filter((k) => k.from !== from) };
    this.save();
    return moved;
  }

  private entry(id: string, o: OwnedItem): Entry {
    return { access: o.access, letIn: [...o.letIn], ...(this.state.items[id]?.owner ? { owner: this.state.items[id]!.owner } : {}) };
  }

  private put(id: string, e: Entry): void {
    this.state = { ...this.state, items: { ...this.state.items, [id]: e } };
    this.save();
  }

  private save(): void {
    writeJson(this.file, this.state);
  }
}

/**
 * Whose work a worktree is. One a chat works in is its chat's owner's, whoever claimed it since (its
 * agent runs in that chat, on that member's word); else its own owner's, its thread's parent's, or
 * that of the one it was forked from.
 */
export function workOwner(state: Pick<DomainState, 'projects'>, book: AccessBook, id: string): string | undefined {
  const all = new Map(workspacesOf(state).map((w) => [w.id, w]));
  const seen = new Set<string>();
  let at = all.get(id);
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    const chat = at.chat ? all.get(at.chat) : undefined;
    const { owner } = book.owned(at);
    if (!chat && owner !== FACTORY_OWNER) return owner;
    const from: string | undefined = at.thread?.parent.replace(/^ws:/, '') ?? at.forkedFrom;
    at = chat ?? (from ? all.get(from) : undefined);
  }
  return undefined;
}

/** Whether a worktree or chat is `peer`'s own work, or its owner let them in (an Open one of someone else's isn't). */
export function worksIn(state: Pick<DomainState, 'projects'>, book: AccessBook, peer: string, id: string): boolean {
  const w = workspacesOf(state).find((x) => x.id === id);
  if (!w) return false;
  const o = book.owned(w);
  if (o.letIn.includes(peer)) return true;
  return o.owner === FACTORY_OWNER ? workOwner(state, book, id) === peer : o.owner === peer;
}

// ---- the per-call check

export const NOT_YOURS = 'That is another member’s: only its owner, people they let in, or an admin can do that. Knock to ask.';
export const NOT_HERE = 'That isn’t on this factory.';

/** Every workspace id a call names (in any string argument, a channel `ws:<id>` too). */
function namedIds(args: readonly unknown[], depth = 0): string[] {
  const out: string[] = [];
  for (const a of args) {
    if (typeof a === 'string') out.push(...(a.match(WS_ID) ?? []));
    else if (depth < 2 && a && typeof a === 'object') out.push(...namedIds(Array.isArray(a) ? a : Object.values(a), depth + 1));
  }
  return out;
}

export interface CallCheck {
  readonly method: string;
  readonly args: readonly unknown[];
  readonly peer: string;
  readonly admin: boolean;
}

/**
 * Why a member may not make this call, or undefined: `refuse` never; `admin` admins only; a private
 * item they may not see, never; `owner` on an item: its owner, whom they let in, or an admin (posting
 * to an Open item: any member).
 */
export function memberRefuses(state: DomainState, book: AccessBook, c: CallCheck): string | undefined {
  const side: MemberSide = sideOf(c.method);
  if (side === 'refuse') return MEMBER_REFUSED;
  if (side === 'admin') return c.admin ? undefined : 'Only an admin of this factory can do that.';
  if (c.method.startsWith('sentinel.')) {
    const refused = sentinelRefuses(c, typeof c.args[0] === 'string' ? book.ownedSentinel(c.args[0], NAMES_A_RUN.has(c.method) ? 'run' : 'sentinel') : undefined);
    if (refused) return refused;
  }
  // These name one chat, and look at it as this member's app is sent it (chats-here.ts): an id that is only in their words is no call on that item.
  if (c.method.startsWith('factory.chats.')) return undefined;
  // Files by path (BLG-1664): only items they may see, and the factory's projects.
  const byPath = fileRefuses(state, { ...c, owned: (w) => book.owned(w) });
  if (byPath) return byPath;
  const ids = new Set(namedIds(c.args));
  if (!ids.size) return undefined;
  const items = workspacesOf(state).filter((w) => ids.has(w.id));
  for (const w of items) {
    const o = book.owned(w);
    if (!maySee(o, c.peer) && (!c.admin || book.sentinelsOwn(w))) return NOT_HERE;
    if (side !== 'owner' || c.admin) continue;
    if (!mayActOn(c.method, o, c.peer, c.admin)) return NOT_YOURS;
  }
  return undefined;
}

// ---- what each member is sent (private-items.ts)

/** The state as a member's app gets it: without others' private items, and nothing about them. */
export function stateForMember(state: DomainState, hidden: ReadonlySet<string>): DomainState {
  if (!hidden.size) return state;
  const theirs = veilOf(state, hidden).clean(state) ?? state;
  if (!theirs.sentinel?.live) return theirs;
  // The runs going now are kept by the run's id alone, which says nothing of whose it is.
  const shown = new Set(theirs.sentinel.runs.map((r) => r.id));
  const live = Object.entries(theirs.sentinel.live).filter(([id]) => shown.has(id));
  return live.length === Object.keys(theirs.sentinel.live).length ? theirs : { ...theirs, sentinel: { ...theirs.sentinel, live: Object.fromEntries(live) } };
}

/**
 * An action as a member's app gets it: the projects without others' private items; any other
 * action that names one is not theirs to see (undefined: send them a fresh snapshot in its place).
 */
export function actionForMember(state: DomainState, action: Action, hidden: ReadonlySet<string>): Action | undefined {
  if (!hidden.size) return action;
  const theirs = veilOf(state, hidden).clean(action);
  return theirs === action || action.type === 'projects' ? theirs : undefined;
}

/** Answers made for the member who asked: the factory's view, and what of a shared sentinel they may take. */
const MADE_FOR_THEM = /^(?:factory\.|sentinel\.sync)/;

/** What a member's call answers, without others' private items. */
export function answerForMember(state: DomainState, method: string, value: unknown, hidden: ReadonlySet<string>, args: readonly unknown[] = []): unknown {
  // Those name another's shared sentinel on purpose, already without its insides (core/sentinel/sync-model.ts).
  // And a call on an unlocked one, which was let through (sentinel-rule.ts), answers that one only.
  // What a member's own computer takes of its own runs is whole, whatever they say.
  if (method.startsWith('sentinel.cover')) return value;
  const [ref] = args;
  const target = TEAM_MAY.has(method) ? (state.sentinel.items.find((s) => s.id === ref)?.id ?? state.sentinel.runs.find((r) => r.id === ref)?.sentinelId ?? state.sentinel.items.find((s) => typeof ref === 'string' && s.name.toLowerCase() === ref.trim().toLowerCase())?.id) : undefined;
  const sentinels = MADE_FOR_THEM.test(method) ? new Set(state.sentinel.items.map((s) => s.id)) : target ? new Set([target]) : undefined;
  const from = sentinels ? new Set([...hidden].filter((id) => !sentinels.has(id))) : hidden;
  return from.size ? veilOf(state, from).cleanOnce(value) : value;
}

/** Whether a message to every screen names an item this member may not see. */
export const messageHidden = (state: DomainState, text: string, hidden: ReadonlySet<string>): boolean => hidden.size > 0 && veilOf(state, hidden).names(text);
