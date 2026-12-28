import type { MendPatch, MendWas } from './mend.js';
import { randomBytes } from 'node:crypto';
import { mkdirSync, promises as fs, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropAgentSession } from '../../agent/runtime/drop-session.js';
import { AgentRef, CLAUDE_AGENT } from '../../protocol.js';
import { KNOWN_RUNTIMES } from '../../shared/agent-runtimes.js';
import { agentName } from '../../shared/agent-label.js';
import { EFFORTS, type Effort } from '../../shared/settings-schema.js';
import { carriedPrompt, transcriptOf } from '../agent-switch.js';
import { chosenAgent } from '../settings.js';
import type { AgentPlace } from '../../agent/types.js';
import { HistorySaver } from '../history-saver.js';
import { type LogItem, type Store, settleRun } from '../store.js';
import { chatFits, chatLimitMessage } from '../../shared/chat-limit.js';
import { SENTINEL_CHAT_DIR, SENTINEL_CHAT_WORK_DIR } from './chat-folder.js';
import { type BotAsk, FIRST_SENTINEL_CHAT, type Mind, type ModelChoice, SENTINEL_CHAT_ID, type SentinelChatPick, type SentinelChats as ChatsState, sentinelChatChannel, sentinelChatOf } from './model.js';
import { botChatId } from './bot.js';
import { type Tips, keptForGood } from './bot-tips.js';
import { EMPTY_MIND, mindIn } from './mind.js';

/**
 * The Sentinel chat (docs/sentinel.md §12): conversations with your own Claude about the whole of
 * Sentinel, kept by the daemon in ~/.beluga/sentinel/chat/ (`chats.json`, and per chat its
 * history and its Claude session in `chats/<id>/`); Claude works in `work/` beside them. One is
 * open at a time; there is always one to write in (`main` first). Clear empties one and starts
 * its Claude afresh; Delete removes it for good, transcript and all. Without a folder (tests, the
 * demo) everything stays in memory. It is quiet: not a workspace, so never in the sidebar's chats
 * or Unread.
 *
 * Each sentinel also has a conversation of its own here (docs/sentinel-bots.md), kept the same way
 * under an id made from the sentinel's (bot.ts): made when it is first used, never the open general
 * one, not counted in the chat limit, and gone with its sentinel.
 */

export interface SentinelChatDeps {
  readonly store: Store;
  /** ~/.beluga (null: memory only). */
  readonly dir: string | null;
  readonly selfId: () => string;
  readonly now?: () => number;
  /** Claude Code's own folder (~/.claude): a deleted chat's transcript goes from there too. */
  readonly claudeDir?: string;
  /** Codex's own folder (~/.codex): a deleted chat's thread goes from there too. */
  readonly codexDir?: string;
  /** The sentinel a chat id is the own conversation of (none: no such sentinel). */
  readonly sentinelOf?: (chat: string) => string | undefined;
}

/** A chat's agent session: its id and the agent it is of (none: Claude's, from before BLG-571). */
interface Saved {
  readonly sessionId?: string;
  readonly runtime?: string;
}


/** A change a sentinel makes to itself after a failed run: offered to you, being tried, or done and still to undo. `at`: when it was changed, so what you change after is never undone with it. */
export type Mending =
  | { readonly is: 'offered'; readonly runId: string; readonly say: string; readonly change: MendPatch }
  | { readonly is: 'tried' | 'done'; readonly runId: string; readonly say: string; readonly was: MendWas; readonly at: number };

interface Entry {
  readonly id: string;
  readonly createdAt: number;
  /** The sentinel it is the own conversation of. */
  readonly bot?: string;
  /** What that sentinel waits for you to answer. */
  readonly ask?: BotAsk;
  /** Beluga offered its dashboard once already. */
  readonly offered?: true;
  /** What is on its mind: the moments it set itself, its last thoughts. */
  readonly mind?: Mind;
  /** A run that failed and that you haven't been told of yet: it thinks about it first, or tries again. */
  readonly owed?: string;
  /** The change it makes to itself after a failed run (mend.ts): waiting for your tap, or being tried; or the last one that worked, to undo. */
  readonly mending?: Mending;
  /** What it noticed and said, by the notice's key, with when: not said again too soon (bot-notice.ts). */
  readonly noticed?: Readonly<Record<string, number>>;
  /** What you picked in its message box: the agent, its model, and how hard it thinks (null: Auto). */
  readonly agent?: AgentRef;
  readonly model?: string;
  readonly effort?: Effort | null;
  /** The request of the last turn it started itself, because it noticed something (Bot.initiative `act`): it only looks in it. */
  readonly acting?: string;
}

interface ChatsFile {
  readonly chats: readonly Entry[];
  readonly active: string;
  /** The tips given in the whole pod (bot-tips.ts). */
  readonly tips?: Tips;
}

/** The most items kept of each chat's history. */
const KEEP = 500;
/** How many things a sentinel said by itself are remembered, so they aren't said twice. */
const NOTICED_KEPT = 60;

export class SentinelChats {
  /** Where its Claude works. */
  readonly workDir: string;
  private readonly root: string | undefined;
  private list: ChatsFile;
  private readonly sessions = new Map<string, Saved>();
  private readonly saver: HistorySaver | undefined;
  private readonly unsubscribe: () => void;
  private lastLog: readonly LogItem[] | undefined;

  constructor(private readonly deps: SentinelChatDeps) {
    this.root = deps.dir ? path.join(deps.dir, ...SENTINEL_CHAT_DIR) : undefined;
    this.workDir = deps.dir ? path.join(deps.dir, ...SENTINEL_CHAT_WORK_DIR) : path.join(os.tmpdir(), 'beluga-sentinel-chat');
    mkdirSync(this.workDir, { recursive: true, mode: 0o700 });
    this.list = this.read();
    for (const c of this.list.chats) this.sessions.set(c.id, this.readState(c.id));
    this.saver = this.root
      ? new HistorySaver({
          log: () => deps.store.getState().log,
          channels: () => new Set(this.list.chats.map((c) => sentinelChatChannel(c.id))),
          idOf: (channel) => {
            const id = sentinelChatOf(channel);
            return id && this.has(id) ? id : undefined;
          },
          write: async (id, items, current) => {
            if (!this.has(id)) return;
            const file = this.chatFile(id, 'history.json');
            mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            const tmp = `${file}.${process.pid}.tmp`;
            await fs.writeFile(tmp, `${JSON.stringify(items)}\n`, { mode: 0o600 });
            if (current() && this.has(id)) renameSync(tmp, file);
            else await fs.rm(tmp, { force: true });
          },
          writeSync: (id, items) => {
            if (this.has(id)) writeJson(this.chatFile(id, 'history.json'), items);
          },
          keep: KEEP,
        })
      : undefined;
    for (const c of this.list.chats) this.load(c.id);
    this.lastLog = deps.store.getState().log;
    this.unsubscribe = deps.store.subscribe(() => {
      const log = deps.store.getState().log;
      if (log === this.lastLog) return;
      this.lastLog = log;
      this.saver?.changed();
    });
  }

  stop(): void {
    this.unsubscribe();
    this.saver?.stop();
  }

  /** What was said is on disk now. */
  flush(): void {
    this.saver?.flush();
  }

  private get now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private chatFile(id: string, name: string): string {
    return path.join(this.root ?? this.workDir, 'chats', id, name);
  }

  has(id: string): boolean {
    return this.list.chats.some((c) => c.id === id);
  }

  /** The chats, as the state shows them. */
  state(): ChatsState {
    return { chats: this.list.chats.map((c) => ({ id: c.id, channel: sentinelChatChannel(c.id), createdAt: c.createdAt, ...(c.bot ? { sentinelId: c.bot } : {}), ...(c.ask ? { ask: c.ask } : {}), ...(c.mind ? { mind: c.mind } : {}), ...pickOf(c) })), active: this.list.active };
  }

  /** chats.json, or the first chat when there's none yet. */
  private read(): ChatsFile {
    const listed = this.root ? readJson<Partial<ChatsFile> | undefined>(path.join(this.root, 'chats.json'), undefined) : undefined;
    const raw = Array.isArray(listed?.chats) ? listed.chats : [];
    const chats = raw.filter((c, i) => typeof c?.id === 'string' && SENTINEL_CHAT_ID.test(c.id) && raw.findIndex((x) => x?.id === c.id) === i).map((c): Entry => {
      const ask = askIn(c.ask);
      const mind = mindIn(c.mind);
      return { id: c.id, createdAt: typeof c.createdAt === 'number' ? c.createdAt : 0, ...(typeof c.bot === 'string' ? { bot: c.bot } : {}), ...(ask ? { ask } : {}), ...(c.offered ? { offered: true as const } : {}), ...(mind ? { mind } : {}), ...noticedIn(c.noticed), ...pickIn(c), ...(typeof c.acting === 'string' ? { acting: c.acting } : {}), ...(typeof c.owed === 'string' ? { owed: c.owed } : {}), ...mendingIn(c.mending) };
    });
    const tips = listed?.tips;
    return { ...withGeneral(chats, listed?.active, this.now), ...(typeof tips?.at === 'number' && typeof tips.no === 'number' ? { tips: { at: tips.at, no: tips.no } } : {}) };
  }

  private readState(id: string): Saved {
    if (!this.root) return {};
    const saved = readJson<{ sessionId?: unknown; runtime?: unknown }>(this.chatFile(id, 'state.json'), {});
    return { ...(typeof saved.sessionId === 'string' ? { sessionId: saved.sessionId } : {}), ...(typeof saved.runtime === 'string' ? { runtime: saved.runtime } : {}) };
  }

  private save(list: ChatsFile): void {
    this.list = { ...(this.list.tips ? { tips: this.list.tips } : {}), ...list };
    if (this.root) writeJson(path.join(this.root, 'chats.json'), this.list);
    this.deps.store.dispatch({ type: 'sentinel_chats', chats: this.state() });
  }

  /** What one chat said before (a run cut off by a quit reads as interrupted), with anything said since. */
  private load(id: string): void {
    const channel = sentinelChatChannel(id);
    const saved = this.root ? readJson<LogItem[]>(this.chatFile(id, 'history.json'), []) : [];
    const live = this.deps.store.getState().log.filter((l) => l.channel === channel);
    const known = new Set(saved.map((l) => l.id));
    if (saved.length) this.deps.store.dispatch({ type: 'history', channel, items: [...saved.map(settleRun), ...live.filter((l) => !known.has(l.id))] });
    this.saver?.loaded(channel);
  }

  /** A new chat, after the others, open now → its id. */
  newChat(): string {
    // The same limit as Your Mac's chats (Settings › Advanced › Limits; 0: no limit).
    const limit = this.deps.store.getState().prefs.chatLimit;
    const general = this.list.chats.filter((c) => !c.bot).length;
    if (!chatFits(general, limit)) throw new Error(chatLimitMessage(general, limit, 'Pod chats'));
    let id = '';
    do id = randomBytes(5).toString('hex');
    while (this.has(id) || id === FIRST_SENTINEL_CHAT);
    this.sessions.set(id, {});
    this.save({ chats: [...this.list.chats, { id, createdAt: this.now }], active: id });
    this.saver?.loaded(sentinelChatChannel(id));
    return id;
  }

  /** Open a chat (which one is open is kept across restarts). */
  openChat(id: string): void {
    const chat = this.list.chats.find((c) => c.id === id);
    if (!chat) throw new Error('That chat was deleted');
    // A sentinel's own is shown on the sentinel: the open general one stays.
    if (!chat.bot && this.list.active !== id) this.save({ ...this.list, active: id });
  }

  // ---- a sentinel's own conversation

  private entryOf = (sentinelId: string): Entry | undefined => this.list.chats.find((c) => c.bot === sentinelId);

  /** Its own conversation, made when there is none yet → its channel. */
  own(sentinelId: string): string {
    const id = botChatId(sentinelId);
    if (!this.has(id)) {
      this.sessions.set(id, {});
      this.save({ ...this.list, chats: [...this.list.chats, { id, createdAt: this.now, bot: sentinelId }] });
      this.saver?.loaded(sentinelChatChannel(id));
    }
    return sentinelChatChannel(id);
  }

  askOf = (sentinelId: string): BotAsk | undefined => this.entryOf(sentinelId)?.ask;

  /** What it waits for (none: answered, or you said something else). */
  setAsk(sentinelId: string, ask: BotAsk | undefined): void {
    this.own(sentinelId);
    if (!ask && !this.askOf(sentinelId)) return;
    this.change(sentinelId, ({ ask: _was, ...rest }) => ({ ...rest, ...(ask ? { ask } : {}) }));
  }

  /** Whether its dashboard may still be offered; asking takes the one time. */
  takeOffer(sentinelId: string): boolean {
    this.own(sentinelId);
    if (this.entryOf(sentinelId)?.offered) return false;
    this.change(sentinelId, (c) => ({ ...c, offered: true }));
    return true;
  }

  noticedOf = (sentinelId: string): Readonly<Record<string, number>> => this.entryOf(sentinelId)?.noticed ?? {};

  /** It said this about itself now; the oldest of many are let go. */
  notice(sentinelId: string, key: string): void {
    this.own(sentinelId);
    const all = Object.entries({ ...this.noticedOf(sentinelId), [key]: this.now }).sort((a, b) => b[1] - a[1]);
    const kept = [...all.filter(([k]) => keptForGood(k)), ...all.filter(([k]) => !keptForGood(k)).slice(0, NOTICED_KEPT)];
    this.change(sentinelId, (c) => ({ ...c, noticed: Object.fromEntries(kept) }));
  }

  /** The tips given so far, by any of them. */
  get tips(): Tips | undefined {
    return this.list.tips;
  }

  /** One gave a tip now, or (`no`) you turned one down. */
  tipped(no = false): void {
    const was = this.list.tips;
    this.save({ ...this.list, tips: no ? { at: was?.at ?? this.now, no: (was?.no ?? 0) + 1 } : { at: this.now, no: was?.no ?? 0 } });
  }

  /** One of them waits for you to say where it tells you. */
  get asksReach(): boolean {
    return this.list.chats.some((c) => c.ask?.offer === 'reach');
  }

  /** It starts a turn itself now, under this request: kept before it goes, across restarts too. */
  startsItself(sentinelId: string, requestId: string): void {
    this.own(sentinelId);
    this.change(sentinelId, (c) => ({ ...c, acting: requestId }));
  }

  /** Whether this request is the turn it started itself. */
  startedItself = (sentinelId: string, requestId: string): boolean => this.entryOf(sentinelId)?.acting === requestId;

  mindOf = (sentinelId: string): Mind => this.entryOf(sentinelId)?.mind ?? EMPTY_MIND;

  setMind(sentinelId: string, mind: Mind): void {
    this.own(sentinelId);
    this.change(sentinelId, (c) => ({ ...c, mind }));
  }

  owedOf = (sentinelId: string): string | undefined => this.entryOf(sentinelId)?.owed;

  /** You are to hear of this failed run (undefined: you did). Kept on disk, so a quit in between hides nothing. */
  owe(sentinelId: string, runId: string | undefined): void {
    this.own(sentinelId);
    if (this.owedOf(sentinelId) === runId) return;
    this.change(sentinelId, ({ owed: _was, ...rest }) => ({ ...rest, ...(runId ? { owed: runId } : {}) }));
  }

  mendingOf = (sentinelId: string): Mending | undefined => this.entryOf(sentinelId)?.mending;

  setMending(sentinelId: string, mending: Mending | undefined): void {
    this.own(sentinelId);
    this.change(sentinelId, ({ mending: _was, ...rest }) => ({ ...rest, ...(mending ? { mending } : {}) }));
  }

  settles(sentinelId: string): void {
    if (this.owedOf(sentinelId)) this.owe(sentinelId, undefined);
  }

  private change(sentinelId: string, next: (c: Entry) => Entry): void {
    this.save({ ...this.list, chats: this.list.chats.map((c) => (c.bot === sentinelId ? next(c) : c)) });
  }

  /** What its conversation takes on disk (0 in memory). */
  bytesOf(sentinelId: string): number {
    if (!this.root) return 0;
    return ['history.json', 'state.json'].reduce((n, file) => {
      try {
        return n + statSync(this.chatFile(botChatId(sentinelId), file)).size;
      } catch {
        return n;
      }
    }, 0);
  }

  // ---- which agent answers there

  private entryIn(channel: string): Entry | undefined {
    const id = sentinelChatOf(channel);
    return id ? this.list.chats.find((c) => c.id === id) : undefined;
  }

  /** The agent a chat runs on: the one picked in its message box, else your default (none: no such chat). */
  agentIn(channel: string): AgentRef | undefined {
    const chat = this.entryIn(channel);
    if (!chat) return undefined;
    const { model: _default, ...base } = chat.agent ?? chosenAgent(this.deps.store.getState().prefs);
    const model = chat.model ?? (chat.agent ? undefined : _default);
    return model ? { ...base, model } : base;
  }

  /** What is picked in a chat's message box ({}: nothing; none: no such chat). */
  pickedIn(channel: string): SentinelChatPick | undefined {
    const chat = this.entryIn(channel);
    return chat && pickOf(chat);
  }

  /**
   * Pick the agent of a chat (undefined: your default), as in any other chat: its model comes with
   * it. The other agent can't read the session here, so it gets the recent conversation with your
   * next message (withCarry), and the chat says so. → false: no such chat.
   */
  pickAgent(channel: string, agent: AgentRef | undefined): boolean {
    const id = this.madeFor(channel);
    if (!id) return false;
    const was = this.agentIn(channel);
    const { model, ...ref } = agent ?? {};
    // Another agent's model may not take the effort picked for the last one: Settings' again.
    this.patch(id, ({ agent: _agent, model: _model, effort: _effort, ...rest }) => ({ ...rest, ...(agent ? { agent: ref as AgentRef } : {}), ...(model ? { model } : {}) }));
    const now = this.agentIn(channel);
    if (was && now && was.runtime !== now.runtime && this.lostTo(id, now.runtime)) {
      const text = `Switched from ${agentName(was)} to ${agentName(now)}. ${agentName(now)} can't read ${agentName(was)}'s session, so it gets the recent conversation with your next message.`;
      this.deps.store.dispatch({ type: 'system', channel, level: 'info', text });
    }
    return true;
  }

  /** Pick the model of a chat's agent ('' or undefined: its default). → false: no such chat. */
  pickModel(channel: string, model: string | undefined): boolean {
    const id = this.madeFor(channel);
    if (!id) return false;
    this.patch(id, ({ model: _model, ...rest }) => ({ ...rest, ...(model ? { model } : {}) }));
    return true;
  }

  /** Pick how hard a chat's agent thinks (null: Auto; undefined: Settings' again). → false: no such chat. */
  pickEffort(channel: string, effort: Effort | null | undefined): boolean {
    const id = this.madeFor(channel);
    if (!id) return false;
    this.patch(id, ({ effort: _effort, ...rest }) => ({ ...rest, ...(effort === undefined ? {} : { effort }) }));
    return true;
  }

  /** What an agent step that names no agent or model runs with: the pick of its sentinel's own chat (none: nothing picked there). */
  stepPick(sentinelId: string): ModelChoice | undefined {
    const chat = this.entryOf(sentinelId);
    if (!chat?.agent && !chat?.model) return undefined;
    const agent = this.agentIn(sentinelChatChannel(chat.id));
    if (!agent) return undefined;
    return { runtime: agent.runtime, ...(agent.model ? { model: agent.model } : {}), ...(chat.effort ? { effort: chat.effort } : {}) };
  }

  /** A message as its run starts: an agent that can't read the session here gets the recent conversation with it (as WorkspaceController.withCarry). */
  withCarry(channel: string, message: string, requestId?: string): string {
    const chat = this.entryIn(channel);
    const agent = this.agentIn(channel);
    const from = chat && agent && this.lostTo(chat.id, agent.runtime);
    if (!from) return message;
    const log = this.deps.store.getState().log.filter((l) => !(requestId && l.type === 'chat' && l.request === requestId));
    const transcript = transcriptOf(log, channel);
    return transcript ? carriedPrompt(from, transcript, message) : message;
  }

  /** The agent whose session is here and that `runtime` can't pick up (none: nothing is lost). */
  private lostTo(id: string, runtime: string): string | undefined {
    const saved = this.sessions.get(id);
    const its = saved?.runtime ?? CLAUDE_AGENT.runtime;
    return saved?.sessionId && its !== runtime ? agentName({ runtime: its, label: KNOWN_RUNTIMES.find((r) => r.id === its)?.label ?? its }) : undefined;
  }

  /** The chat a channel is, made now when it is a sentinel's own that has none yet. */
  private madeFor(channel: string): string | undefined {
    const id = sentinelChatOf(channel);
    if (!id || this.has(id)) return id;
    const sentinel = this.deps.sentinelOf?.(id);
    if (!sentinel) return undefined;
    this.own(sentinel);
    return id;
  }

  private patch(id: string, next: (c: Entry) => Entry): void {
    this.save({ ...this.list, chats: this.list.chats.map((c) => (c.id === id ? next(c) : c)) });
  }

  /** Clear: its messages go, and its Claude starts a fresh conversation; the chat stays. */
  clear(id: string): void {
    if (!this.has(id)) throw new Error('That chat was deleted');
    const channel = sentinelChatChannel(id);
    this.deps.store.dispatch({ type: 'clear', channel });
    this.deps.store.dispatch({ type: 'context_reset', channel });
    this.forget(id);
  }

  /** A fresh Claude conversation in that chat next time. */
  private forget(id: string): void {
    this.sessions.set(id, {});
    if (this.root) writeJson(this.chatFile(id, 'state.json'), {});
  }

  /**
   * Delete a chat for good: its messages, its folder, its agent's record (Claude's transcript, Codex's thread). The one beside it opens
   * if it was the open one; deleting the last leaves a fresh empty first chat. Stopping its run first
   * is the caller's.
   */
  async deleteChat(id: string): Promise<void> {
    const at = this.list.chats.findIndex((c) => c.id === id);
    if (at < 0) return;
    const channel = sentinelChatChannel(id);
    const { sessionId, runtime } = this.sessions.get(id) ?? {};
    const rest = this.list.chats.filter((c) => c.id !== id);
    // The one beside it, among the general ones (there is always one).
    const beside = [...rest.slice(at), ...rest.slice(0, at).reverse()].find((c) => !c.bot)?.id;
    const { chats, active } = withGeneral(rest, this.list.active === id ? beside : this.list.active, this.now);
    this.sessions.delete(id);
    this.list = { chats, active };
    this.deps.store.dispatch({ type: 'clear', channel });
    this.deps.store.dispatch({ type: 'context_reset', channel });
    if (this.root) await fs.rm(path.dirname(this.chatFile(id, 'x')), { recursive: true, force: true });
    if (sessionId) await dropAgentSession(this.workDir, sessionId, runtime, { ...(this.deps.claudeDir ? { claude: this.deps.claudeDir } : {}), ...(this.deps.codexDir ? { codex: this.deps.codexDir } : {}) });
    for (const c of chats) if (!this.sessions.has(c.id)) this.sessions.set(c.id, {});
    this.save(this.list);
    for (const c of chats) this.saver?.loaded(sentinelChatChannel(c.id));
  }

  /**
   * Where a chat's Claude runs: its own folder (files it makes there need no approval), its own
   * resumable session. Your runs only; a chat that's gone gets nothing (a message to the first one
   * after it was deleted brings it back, so the phone's Chat never goes nowhere).
   */
  place(channel: string, from: string): AgentPlace | undefined {
    const id = sentinelChatOf(channel);
    if (!id || from !== this.deps.selfId()) return undefined;
    const sentinel = this.has(id) ? undefined : this.deps.sentinelOf?.(id);
    if (sentinel) this.own(sentinel);
    else if (!this.has(id)) {
      if (id !== FIRST_SENTINEL_CHAT) return undefined;
      this.save({ ...this.list, chats: [{ id, createdAt: this.now }, ...this.list.chats] });
    }
    // The agent picked there, else your default, named here so its session is known to be its (another agent's can't be picked up: see withCarry).
    const picked = this.pickedIn(channel) ?? {};
    const agent = this.agentIn(channel) ?? chosenAgent(this.deps.store.getState().prefs);
    const was = this.sessions.get(id);
    const resume = (was?.runtime ?? 'claude') === agent.runtime ? was?.sessionId : undefined;
    return {
      cwd: this.workDir,
      additionalDirectories: [],
      autoEdit: true,
      agent,
      ...(picked.model ? { model: picked.model } : {}),
      ...(picked.effort !== undefined ? { effort: picked.effort } : {}),
      ...(resume ? { resume } : {}),
      onSession: (next) => {
        if (!this.has(id) || next === this.sessions.get(id)?.sessionId) return;
        const saved = { sessionId: next, runtime: agent.runtime };
        this.sessions.set(id, saved);
        if (this.root) writeJson(this.chatFile(id, 'state.json'), saved);
      },
    };
  }
}

/** There is always a general chat to write in, and one of them is the open one. */
function withGeneral(chats: readonly Entry[], active: string | undefined, now: number): ChatsFile {
  const general = chats.filter((c) => !c.bot);
  const all = general.length ? chats : [{ id: FIRST_SENTINEL_CHAT, createdAt: now }, ...chats];
  return { chats: all, active: general.some((c) => c.id === active) ? active! : (general[0]?.id ?? FIRST_SENTINEL_CHAT) };
}

/** What is picked in a chat, as its state and its file have it. */
const pickOf = (c: SentinelChatPick): SentinelChatPick => ({ ...(c.agent ? { agent: c.agent } : {}), ...(c.model ? { model: c.model } : {}), ...(c.effort !== undefined ? { effort: c.effort } : {}) });

/** A saved pick, what of it reads. */
function pickIn(raw: SentinelChatPick): SentinelChatPick {
  const agent = AgentRef.safeParse(raw.agent);
  const effort = raw.effort === null ? null : EFFORTS.find((e) => e === raw.effort);
  return pickOf({ ...(agent.success ? { agent: agent.data } : {}), ...(typeof raw.model === 'string' ? { model: raw.model } : {}), ...(effort !== undefined ? { effort } : {}) });
}

/** What was noticed, what of it reads. */
function noticedIn(raw: unknown): Pick<Entry, 'noticed'> {
  if (!raw || typeof raw !== 'object') return {};
  const all = Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === 'number');
  return all.length ? { noticed: Object.fromEntries(all) } : {};
}

/** A saved question, when it reads. */
/** A change of its own as it was kept; one that doesn't read is let go, and nothing is changed by it. */
function mendingIn(raw: Mending | undefined): { mending?: Mending } {
  if (!raw || typeof raw !== 'object' || typeof raw.runId !== 'string' || typeof raw.say !== 'string' || !['offered', 'tried', 'done'].includes(raw.is)) return {};
  return raw.is === 'offered' ? (raw.change && typeof raw.change === 'object' ? { mending: raw } : {}) : raw.was && Array.isArray(raw.was.steps) ? { mending: raw } : {};
}

function askIn(raw: BotAsk | undefined): BotAsk | undefined {
  if (!raw || typeof raw.id !== 'string' || typeof raw.text !== 'string' || typeof raw.at !== 'number' || !Array.isArray(raw.choices)) return undefined;
  const choices = raw.choices.filter((c) => typeof c === 'string' && c.trim());
  const does = Object.entries(raw.does ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string' && choices.includes(e[0]));
  return choices.length ? { id: raw.id, text: raw.text, choices, at: raw.at, ...(typeof raw.runId === 'string' ? { runId: raw.runId } : {}), ...(raw.offer === 'tile' || raw.offer === 'mend' || raw.offer === 'reach' ? { offer: raw.offer } : {}), ...(raw.tip ? { tip: true as const } : {}), ...(raw.does ? { does: Object.fromEntries(does) } : {}), ...(typeof raw.metric === 'string' ? { metric: raw.metric } : {}), ...(typeof raw.thought === 'string' ? { thought: raw.thought } : {}) } : undefined;
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}
