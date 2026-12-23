import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { WsRole } from '../../protocol.js';
import { type ChatKnock, KNOCK_TTL_MS, type MyChatKnock } from '../friend-share-store.js';
import type { Intent } from '../intents.js';
import type { NoticeEvent } from '../notify.js';
import type { Action } from '../store.js';
import { ShareMsg } from './protocol.js';

/**
 * Knocking on a friend's chat (docs/network.md): you opened a link to a chat on their computer (one
 * Beluga posts in Slack, say), and ask to be let in. They get a card in that chat, the bell and the
 * phone: Let In as Viewer, as Editor, or Not Now. Letting you in shares that one chat, as Share does.
 *
 * What keeps it safe:
 * - A link opens nothing by itself. Only a person's answer on the owner's side shares anything.
 * - Friends only, over the encrypted link between the two computers, which proves who knocks. The
 *   card shows the name the owner knows them by; the knock carries no words of its own.
 * - Until you answer, the one who knocks learns nothing: not the chat's name, nor whether it is still
 *   there (a chat that is gone looks like a knock nobody answered).
 * - A friend's role counts for everything of a project they have. So someone who has a part of it
 *   already comes in with the role they have: a knock never raises it. When that changed since the
 *   card was drawn, nothing is shared until you looked again.
 * - A few new knocks an hour at most from one friend, taken back or not, and after Not Now the same
 *   chat stays quiet for an hour.
 *
 * File: `chat-knocks.json` (knocks at your door, and yours, until answered or a day old).
 */

type KnockMsg = Extract<ShareMsg, { k: 'chat_knock' | 'chat_knock_answer' | 'chat_knock_cancel' }>;

/** Between your own computers: a friend's message about a knock, for the one that has the chat or the knock. */
export const KNOCK_CHANNEL = 'share.knock';
const Passed = z.object({ f: z.string().min(1).max(200), m: ShareMsg });

const QUIET_MS = 3_600_000;
/** Let in this soon after knocking: you're still waiting, so it opens by itself. */
const OPEN_WITHIN_MS = 15 * 60_000;
/** New knocks an hour from one friend, also those they took back. */
const MAX_FROM_ONE = 5;

export interface ChatKnockDeps {
  readonly dir: string;
  readonly isFriend: (peerId: string) => boolean;
  readonly nameFor: (peerId: string) => string;
  /** You blocked them: their knocks go unanswered and unseen. */
  readonly blocked: (peerId: string) => boolean;
  /** Why their Beluga can't take a knock (undefined: it can). */
  readonly cannot: (peerId: string) => string | undefined;
  readonly send: (to: string, m: KnockMsg) => void;
  /** To your other computers → how many took it. */
  readonly pass: (payload: unknown) => number;
  /** A chat or worktree of yours that can be shared (here, and not archived). */
  readonly chat: (workspaceId: string) => { readonly title: string; readonly kind: 'worktree' | 'chat' } | undefined;
  /** What a friend may do in this chat now, and in what they have of its project already. */
  readonly roles: (workspaceId: string, peerId: string) => { readonly here?: WsRole; readonly project?: WsRole };
  /** Share this one chat; throws when it can't. */
  readonly letIn: (peerId: string, workspaceId: string, role: WsRole) => void;
  /** A friend's chat that is shared with you now. */
  readonly arrived: (owner: string, workspaceId: string) => boolean;
  readonly dispatch: (action: Action) => void;
  readonly notify: (e: NoticeEvent) => void;
  readonly intend: (intent: Intent) => void;
  readonly now?: () => number;
}

const newId = (): string => `ck_${randomBytes(9).toString('base64url')}`;
const roleWords = (role: WsRole): string => (role === 'contribute' ? 'as an editor' : 'as a viewer');

export class ChatKnocks {
  private knocks: readonly ChatKnock[] = [];
  private mine: readonly MyChatKnock[] = [];
  /** Let in, waiting for the chat to arrive to open it: my knock's id. */
  private readonly opening = new Set<string>();
  /** Told not now lately: `<friend>:<chat>` → when. */
  private readonly declined = new Map<string, number>();
  /** When each friend's last new knocks came. */
  private readonly came = new Map<string, readonly number[]>();

  constructor(private readonly deps: ChatKnockDeps) {}

  start(): void {
    this.load();
    this.publish();
  }

  // ---------------------------------------------------------------- yours

  /** Knock on a friend's chat. Knocking again while they haven't answered changes nothing. */
  knock(owner: string, workspaceId: string): MyChatKnock {
    if (!this.deps.isFriend(owner)) throw new Error('You can knock on friends only. Add them as a friend first');
    const why = this.deps.cannot(owner);
    if (why) throw new Error(why);
    const had = this.mine.find((k) => k.owner === owner && k.workspaceId === workspaceId && this.fresh(k));
    if (had) return had;
    const k: MyChatKnock = { id: newId(), owner, name: this.deps.nameFor(owner), workspaceId, at: this.now() };
    this.keepMine([k, ...this.mine.filter((x) => !(x.owner === owner && x.workspaceId === workspaceId))].slice(0, 50));
    this.deps.send(owner, { k: 'chat_knock', id: k.id, ws: workspaceId, at: k.at });
    return k;
  }

  /** Take a knock of yours back. */
  cancel(id: string): void {
    const k = this.mine.find((x) => x.id === id);
    if (!k) return;
    this.keepMine(this.mine.filter((x) => x !== k));
    this.deps.send(k.owner, { k: 'chat_knock_cancel', id });
  }

  private onAnswer(from: string, m: Extract<KnockMsg, { k: 'chat_knock_answer' }>): boolean {
    // Only the friend it was sent to answers it, and only about the chat it named.
    const k = this.mine.find((x) => x.id === m.id && x.owner === from);
    if (!k) return false;
    if (m.answer === 'no') {
      this.keepMine(this.mine.filter((x) => x !== k));
      this.deps.notify({ kind: 'people', title: `${k.name} didn’t let you in`, body: 'They said not now, or the chat isn’t there any more.', key: `chat-knock-no:${k.id}` });
      return true;
    }
    if (this.now() - k.at < OPEN_WITHIN_MS) this.opening.add(k.id);
    else this.keepMine(this.mine.filter((x) => x !== k));
    this.deps.notify({ kind: 'people', tag: 'joined', title: `${k.name} let you in ${roleWords(m.answer)}`, body: m.answer === 'contribute' ? 'You can talk to their agent there. The chat is in Projects.' : 'You can follow along. The chat is in Projects.', key: `chat-knock-in:${k.id}` });
    this.openArrived();
    return true;
  }

  private openArrived(): void {
    for (const k of this.mine.filter((x) => this.opening.has(x.id) && this.deps.arrived(x.owner, x.workspaceId))) {
      this.opening.delete(k.id);
      this.keepMine(this.mine.filter((x) => x !== k));
      this.deps.intend({ type: 'navigate', view: { kind: 'shared', owner: k.owner, id: k.workspaceId, tab: 'chat' } });
    }
  }

  // ---------------------------------------------------------------- at your door

  answer(id: string, answer: WsRole | 'decline'): void {
    const k = this.knocks.find((x) => x.id === id);
    if (!k || !this.fresh(k)) {
      if (k) this.drop(k);
      throw new Error('That knock isn’t here any more');
    }
    if (answer === 'decline') {
      this.declined.set(`${k.peerId}:${k.workspaceId}`, this.now());
      this.line(k, `You said not now to ${k.name}`);
      this.reply(k, 'no');
      return;
    }
    if (!this.deps.isFriend(k.peerId) || this.deps.blocked(k.peerId)) {
      this.drop(k);
      throw new Error(`${k.name} isn’t your friend any more, or you blocked them. Beluga let nobody in`);
    }
    if (!this.deps.chat(k.workspaceId)) {
      this.reply(k, 'no');
      throw new Error(`${k.title} isn’t there any more`);
    }
    // The card said what they have of the project. It changed since: say so on the card, and share nothing yet.
    const project = this.deps.roles(k.workspaceId, k.peerId).project;
    if (project !== k.role) {
      const { role: _was, ...rest } = k;
      this.keep(this.knocks.map((x) => (x === k ? { ...rest, ...(project ? { role: project } : {}) } : x)));
      throw new Error(`What ${k.name} can do in this project changed since they knocked. Look at the card again, then answer`);
    }
    const role = project ?? answer;
    // Sharing can say no (their Beluga is too old): the knock stays.
    this.deps.letIn(k.peerId, k.workspaceId, role);
    this.line(k, `You let ${k.name} in ${roleWords(role)}`);
    this.reply(k, role);
  }

  private onKnock(from: string, m: Extract<KnockMsg, { k: 'chat_knock' }>, passed: boolean): void {
    // Sent long ago (one of you was away): they aren't waiting any more.
    if (this.deps.blocked(from) || (m.at !== undefined && !this.fresh({ at: m.at }))) return;
    const reply = (answer: WsRole | 'no'): void => this.deps.send(from, { k: 'chat_knock_answer', id: m.id, answer });
    const chat = this.deps.chat(m.ws);
    if (!chat) {
      // Another computer of yours may have it. Nobody says it isn't there: that alone would tell them something.
      if (!passed) this.deps.pass({ f: from, m });
      return;
    }
    const roles = this.deps.roles(m.ws, from);
    if (roles.here) return reply(roles.here);
    const quietSince = this.declined.get(`${from}:${m.ws}`);
    if (quietSince !== undefined && this.now() - quietSince < QUIET_MS) return reply('no');
    const waiting = this.knocks.filter((x) => this.fresh(x));
    const had = waiting.find((x) => x.peerId === from && x.workspaceId === m.ws);
    if (!had) {
      const lately = (this.came.get(from) ?? []).filter((t) => this.now() - t < QUIET_MS);
      if (lately.length >= MAX_FROM_ONE) return;
      this.came.set(from, [...lately, this.now()]);
    }
    // Its own id here: the one in the message is theirs to choose, and only goes back to them.
    const k: ChatKnock = { id: had?.id ?? newId(), theirs: m.id, peerId: from, name: this.deps.nameFor(from), workspaceId: m.ws, title: chat.title, kind: chat.kind, ...(roles.project ? { role: roles.project } : {}), at: this.now() };
    this.keep([...waiting.filter((x) => x !== had), k]);
    if (had) return;
    this.deps.dispatch({ type: 'system', id: `chat-knock-${k.id}`, channel: `ws:${m.ws}`, text: `${k.name} knocked: they’d like to join this chat` });
    this.deps.notify({ kind: 'needsYou', tag: 'invited', title: `${k.name} is knocking on ${k.title}`, body: 'They opened a link to this chat and ask to be let in.', channel: `ws:${m.ws}`, need: `chat-knock:${k.id}`, key: `chat-knock:${k.id}` });
  }

  private reply(k: ChatKnock, answer: WsRole | 'no'): void {
    this.drop(k);
    this.deps.send(k.peerId, { k: 'chat_knock_answer', id: k.theirs, answer });
  }

  private drop(k: ChatKnock): void {
    this.keep(this.knocks.filter((x) => x.id !== k.id));
  }

  private line(k: ChatKnock, text: string): void {
    this.deps.dispatch({ type: 'system', channel: `ws:${k.workspaceId}`, text });
  }

  // ---------------------------------------------------------------- frames and changes

  /** A friend's message, over their own link (`passed`: heard by another computer of yours, and passed here). */
  receive(from: string, m: KnockMsg, passed = false): void {
    if (!this.deps.isFriend(from)) return;
    if (m.k === 'chat_knock') return this.onKnock(from, m, passed);
    if (m.k === 'chat_knock_answer') {
      if (!this.onAnswer(from, m) && !passed) this.deps.pass({ f: from, m });
      return;
    }
    const k = this.knocks.find((x) => x.theirs === m.id && x.peerId === from);
    if (k) {
      this.line(k, `${k.name} took their knock back`);
      this.drop(k);
    } else if (!passed) this.deps.pass({ f: from, m });
  }

  /** What another computer of yours heard from a friend and passed on. */
  receivePassed(payload: unknown): void {
    const got = Passed.safeParse(payload);
    if (got.success && isKnockMsg(got.data.m)) this.receive(got.data.f, got.data.m, true);
  }

  onAction(action: Action): void {
    if (action.type === 'shared_add' && this.opening.size) this.openArrived();
    if (action.type !== 'projects') return;
    // The chat went (archived, deleted), or nobody answered in a day.
    for (const k of this.knocks.filter((x) => !this.deps.chat(x.workspaceId) || !this.fresh(x))) this.reply(k, 'no');
    if (this.mine.some((k) => !this.fresh(k))) this.keepMine(this.mine.filter((k) => this.fresh(k)));
  }

  private get now(): () => number {
    return this.deps.now ?? Date.now;
  }

  private fresh(k: { readonly at: number }): boolean {
    return this.now() - k.at < KNOCK_TTL_MS;
  }

  private keep(knocks: readonly ChatKnock[]): void {
    this.knocks = knocks;
    this.save();
  }

  private keepMine(mine: readonly MyChatKnock[]): void {
    this.mine = mine;
    this.save();
  }

  private publish(): void {
    this.deps.dispatch({ type: 'fshare_knocks', knocks: this.knocks, mine: this.mine });
  }

  private get file(): string {
    return path.join(this.deps.dir, 'chat-knocks.json');
  }

  private load(): void {
    const saved = Saved.safeParse(readJson(this.file));
    if (!saved.success) return;
    this.knocks = saved.data.knocks.filter((k) => this.fresh(k)) as readonly ChatKnock[];
    this.mine = saved.data.mine.filter((k) => this.fresh(k));
  }

  private save(): void {
    this.publish();
    try {
      writeJson(this.file, { knocks: this.knocks, mine: this.mine });
    } catch (err) {
      console.warn('[knock] the knocks could not be saved:', err);
    }
  }
}

const Role = z.enum(['contribute', 'view']);
const Saved = z.object({
  knocks: z.array(z.object({ id: z.string(), theirs: z.string(), peerId: z.string(), name: z.string(), workspaceId: z.string(), title: z.string(), kind: z.enum(['worktree', 'chat']), role: Role.optional(), at: z.number() })),
  mine: z.array(z.object({ id: z.string(), owner: z.string(), name: z.string(), workspaceId: z.string(), at: z.number() })),
});

export const isKnockMsg = (m: ShareMsg): m is KnockMsg => m.k === 'chat_knock' || m.k === 'chat_knock_answer' || m.k === 'chat_knock_cancel';
