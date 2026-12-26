import { randomUUID } from 'node:crypto';
import type { ThreadStartInput, ThreadTools } from '../../agent/types.js';
import type { AgentRef } from '../../protocol.js';
import { ASSISTANT_TITLE, isAssistant, THIS_COMPUTER } from '../../shared/assistant.js';
import { isSentinelChat } from '../sentinel/model.js';
import { autoContinueFor, limitResumeAt } from '../../shared/auto-continue.js';
import { limitStops } from '../auto-continue.js';
import { LOCAL_RUNTIME } from '../../shared/local-endpoints.js';
import { decodeFailure } from '../../shared/run-failure.js';
import type { Effort } from '../../shared/settings-schema.js';
import { type RunsFor, subscribedModels } from '../../shared/subscriptions.js';
import { type ThreadRecord, type ThreadState, type ThreadWork } from '../../shared/threads.js';
import { CHATS_PROJECT } from '../../workspaces/manager.js';
import type { DeleteLoss, Project, Workspace } from '../../workspaces/types.js';
import { hiddenGoes } from '../chat-links/put-away.js';
import type { RunMethod, RunView } from '../chat-links/run-view.js';
import { familyIds } from './family.js';
import { type Action, type Store, isRunning } from '../store.js';
import { ThreadDelivery, type ParentPlace } from './delivery.js';
import type { TaskPlaces } from '../board/task-places.js';
import { EFFORTS, chosenAgent } from '../settings.js';
import type { ModelChoice } from '../sentinel/model.js';
import { HERE_ONLY, awayPlace, awayStartedWords, elsewhere, awayStatusLines, startAwayThread } from './away.js';
import { AwayFollower } from './away-follow.js';
import { type ThreadLive, type ThreadNode, capSummary, deriveThreadState, isDescendant, isReportable, requestEnd, settleStale, stopOrder, subtree, threadAsks, threadEndOf, threadLimitProblem, threadMessagePrompt, threadTaskPrompt } from './model.js';

/**
 * Child threads: what the thread tools do, with limits, scope and harness choice enforced here.
 * Beluga supplies tools, state and views; the orchestrating chat makes every decision. The calling
 * chat comes from forRun (the run's own channel), never from a tool's argument.
 */

const WS = 'ws:';
/** A status wait goes on through these. */
const STILL_WORKING: readonly ThreadState[] = ['queued', 'running', 'waiting_limit'];
/** What a run that a person's Stop reached gets when it tries to do more. */
const RUN_STOPPED = 'A person stopped this chat, so this run cannot start threads or message them. Beluga did nothing. End your turn.';
/** The same, when the chat was archived or deleted before the new thread could begin. */
const CHAT_WENT = 'This chat was archived or deleted, so its new thread did not start. Beluga put the thread away with the chat. End your turn.';

export interface ThreadServiceDeps {
  readonly store: Store;
  readonly selfId: () => string;
  readonly projects: () => readonly Project[];
  readonly find: (id: string) => Workspace | undefined;
  readonly setThread: (id: string, thread: ThreadRecord) => void;
  readonly newWorktree: (projectId: string, name: string, opts: { readonly base?: string; readonly agent?: AgentRef; readonly thread: ThreadRecord }) => Promise<Workspace | undefined>;
  readonly newChat: (projectId: string, title: string, opts: { readonly dir?: string; readonly thread: ThreadRecord; readonly titleFrom?: string }) => Promise<Workspace | undefined>;
  readonly setAgent: (id: string, agent: AgentRef) => void;
  /** The subscription picked in the parent chat, for the thread too (a fork keeps its source's the same way). */
  readonly followPick: (id: string, parent: string) => void;
  readonly setEffort: (id: string, effort: Effort) => void;
  /** Send a prompt under `requestId`. The chat shows `shown` as sent by an agent. */
  readonly ask: (prompt: string, channel: string, requestId: string, opts: { readonly urgent: boolean; readonly shown: string; /** On a factory: the member the thread's turn acts for. */ readonly member: string | undefined }) => void;
  /** One chat's words as another can use them: the scratch files they name, kept for it (handed-files.ts). `asks`: they say what to do, so they stay as written. */
  readonly handed?: (text: string, from: string, to: string, asks?: boolean) => string;
  readonly stopRun: (channel: string) => void;
  readonly runsAgent: (agent: AgentRef) => boolean;
  /** Whether a runtime takes a message into a running turn (undefined: your default agent's). */
  readonly canSteer: (runtime: string | undefined) => boolean;
  /** Run a parent with its batch of results. The chat shows `line` first. */
  /** On a factory: whom the turn that answered a request acted for. */
  readonly actedFor?: (requestId: string) => string | undefined;
  readonly wake: (channel: string, prompt: string, line: string, requestId: string, member: string | undefined) => void;
  /** Whether a Your Mac chat still exists. */
  readonly hasMacChat: (channel: string) => boolean;
  /** The sentinel whose own chat this is (none: another chat, or the sentinel is gone): what it is called, and its project. */
  readonly sentinelChat?: (channel: string) => SentinelParent | undefined;
  /** What an agent this sentinel's chat or run starts runs with, when it names none (minds.ts; none: your default). */
  readonly sentinelStarts?: (channel: string) => ModelChoice | undefined;
  /** A person's agent terminal has this chat: a run there is refused until it closes. */
  readonly terminalDriving: (channel: string) => boolean;
  /** A person's archive or delete of this chat is under way: results wait to see how it ends. */
  readonly leaving?: (id: string) => boolean;
  /** A thread just made, whose chat may have gone meanwhile: it goes where the chat went. → whether it did (false: the chat is here). */
  readonly goWith?: (child: string, parent: string) => Promise<boolean>;
  /** Archive a chat as the app does, its threads with it (family.ts). → whether it went. */
  readonly archive?: (id: string, caller: string) => Promise<boolean>;
  /** Delete a chat as the app does, its threads with it; `told`: the threads whose work may go. → whether it went. */
  readonly remove?: (id: string, told: readonly string[], caller: string) => Promise<boolean>;
  /** What deleting a worktree would lose (uncommitted files, commits pushed nowhere); rejects when Beluga cannot tell. */
  readonly deleteLoss?: (id: string) => Promise<DeleteLoss>;
  /** An agent's message reached this chat: when it is a sentinel's that nobody asked for, the chat counts as the sentinel's from now on. */
  readonly markSentinel?: (id: string) => void;
  /** Bring an archived chat back for a message; throws why when it stays archived. */
  readonly restore?: (id: string) => Promise<void>;
  /** Bring a worktree thread's work back to its parent worktree (BLG-1614). `parent`: unset when the parent is no worktree. */
  readonly carry?: (child: Workspace, parent: Workspace | undefined, busy: () => boolean, hold?: string) => Promise<ThreadWork | undefined>;
  readonly wakeMs?: number;
  /** Your computers and the factories you're in, for a thread started there (BLG-1667). */
  readonly places?: TaskPlaces;
  /** Where threads on other places are kept across restarts (BLG-1683); none: memory only. */
  readonly awayFile?: string;
  /** How often a thread on another place is asked how its turn stands. */
  readonly awayPollMs?: number;
}

/** The chat a thread starts from. */
interface ThreadParent {
  readonly title: string;
  readonly root: string;
  readonly depth: number;
  readonly ws?: Workspace;
  /** A sentinel's own chat: the project a thread works in when none is named. */
  readonly projectId?: string;
}

/** A sentinel as the chat its threads belong to (docs/sentinel-bots.md). */
export interface SentinelParent {
  readonly title: string;
  readonly projectId?: string;
}

/** What a turn may do with threads when it is a sentinel's and nobody asked for it (docs/sentinel-bots.md). */
export interface ThreadRunOptions {
  /** A sentinel's run at work: it starts and follows threads for the sentinel's own chat, and never puts one away. */
  readonly inRun?: boolean;
  /** Its threads start on this computer only: what runs on another one can't be told from yours there. */
  readonly hereOnly?: boolean;
}


/** What a sentinel's run gets when it tries to put a thread away. */
const RUN_KEEPS = 'A whale’s run does not archive or delete threads: the user does that, or asks for it in the whale’s own chat.';

interface Waiter {
  readonly check: () => void;
  readonly end: () => void;
}

export class ThreadService {
  /** Requests sent in this process with no final event yet. After a restart this is empty: an owed turn is interrupted. */
  private readonly sent = new Set<string>();
  /** Starts with a key still making their chat: a repeat joins the same start. */
  private readonly starting = new Map<string, Promise<string>>();
  /** Slots held by starts still making their chat, by tree root. */
  private readonly reserved = new Map<string, number>();
  private readonly waiters = new Set<Waiter>();
  /** How many times a person's Stop reached each chat. A run compares it with the count at its start. */
  private readonly stopCounts = new Map<string, number>();
  private readonly offAction: () => void;
  private readonly delivery: ThreadDelivery;

  /** Threads this computer's chats started on other places (BLG-1667, BLG-1683). */
  readonly away: AwayFollower;

  constructor(private readonly deps: ThreadServiceDeps) {
    this.away = new AwayFollower({
      store: deps.store,
      ...(deps.places ? { places: deps.places } : {}),
      ...(deps.awayFile ? { file: deps.awayFile } : {}),
      busy: (parent) => this.liveMap().has(parent),
      // A thread on another place says nothing of whom it acted for.
      wake: (parent, prompt, line, requestId) => deps.wake(parent, prompt, line, requestId, undefined),
      ...(deps.awayPollMs !== undefined ? { pollMs: deps.awayPollMs } : {}),
    });
    this.delivery = new ThreadDelivery({
      selfId: deps.selfId,
      nodes: () => this.nodes(),
      place: (parent) => this.placeOf(parent),
      busy: (parent) => this.liveMap().has(parent),
      describe: (n) => {
        const ws = deps.find(n.id);
        return { title: ws?.name ?? n.id, agent: ws?.agent?.label ?? 'default agent' };
      },
      setThread: deps.setThread,
      owe: (parent, requestId) => this.owe(parent, requestId),
      wake: deps.wake,
      ...(deps.carry ? { carry: (n: ThreadNode) => this.carryOf(n) } : {}),
      ...(deps.wakeMs !== undefined ? { wakeMs: deps.wakeMs } : {}),
    });
    this.offAction = deps.store.onAction((action) => this.onAction(action));
  }

  /** The threads whose results this request brings to their chat (none: it isn't such a turn). */
  resultsIn(requestId: string): readonly string[] {
    return this.delivery.resultsIn(requestId);
  }

  /**
   * The tools for one run, bound to its chat. A parent is a workspace chat, a Your Mac chat or a
   * sentinel's own chat: never the room or a chat with friends. `run`: a sentinel's turn nobody
   * asked for; its run's threads belong to the sentinel's own chat (`channel`).
   */
  forRun(channel: string, acts: () => string | undefined = () => undefined, view?: RunView, run?: ThreadRunOptions): ThreadTools | undefined {
    if (!channel.startsWith(WS) && !isAssistant(channel) && !this.deps.sentinelChat?.(channel)) return undefined;
    const born = this.stopCounts.get(channel) ?? 0;
    const reached = (): boolean => (this.stopCounts.get(channel) ?? 0) !== born;
    return {
      start: async (input) => {
        if (reached()) throw new Error(RUN_STOPPED);
        if (run?.hereOnly && elsewhere(input.place)) throw new Error(HERE_ONLY);
        return this.start(channel, input, reached, acts(), view);
      },
      status: (input) => this.status(channel, input, view),
      message: (input) => {
        if (reached()) throw new Error(RUN_STOPPED);
        return this.message(channel, input, acts(), view);
      },
      stop: (input) => {
        // A thread on another place (BLG-1683): stopped there, if it's this chat's.
        const away = this.away.find(input.id);
        const refused = away && channel.startsWith(WS) ? view?.refuses('threads.stop', channel.slice(WS.length)) : undefined;
        if (refused) return Promise.reject(new Error(refused));
        if (away) return away.parent === channel ? this.away.stop(away.id, 'agent') : Promise.reject(new Error(`Thread "${input.id}" is not under this chat.`));
        return this.stopThreads(channel, input, view);
      },
      archive: (input) => (run?.inRun ? Promise.reject(new Error(RUN_KEEPS)) : this.archiveThread(channel, input, view)),
      remove: (input) => (run?.inRun ? Promise.reject(new Error(RUN_KEEPS)) : this.removeThread(channel, input, view)),
    };
  }

  /**
   * A person's Stop on a chat: every thread under it stops, depth first, and nothing wakes a parent
   * for them. Every run it reached is refused more work, also when its call lands late. The chat's
   * own run stays with its caller (see stopChat). Answers how many threads stopped.
   */
  stopTree(channel: string): number {
    this.stopCounts.set(channel, (this.stopCounts.get(channel) ?? 0) + 1);
    return this.stopUnder(channel);
  }

  /** A person's Stop All Running: as stopTree, for the threads under the chat. The chat's own turn goes on, and can start more. */
  stopUnder(channel: string): number {
    const order = stopOrder(this.nodes(), channel);
    for (const n of order) this.stopCounts.set(n.channel, (this.stopCounts.get(n.channel) ?? 0) + 1);
    const { stopped } = this.stopNodes(order, 'person', 'Stopped by a person, with its parent chat.');
    // Results not yet delivered stay on the record: thread_status and the child's chat have them.
    for (const n of subtree(this.nodes(), channel)) this.claim(n);
    return stopped;
  }

  /**
   * Beluga's auto-continue told a thread waiting on your usage limit to go on (core/auto-continue.ts):
   * that turn is owed to the parent, as the one the limit stopped was.
   */
  limitContinued(channel: string, requestId: string): void {
    const n = this.nodes().find((x) => x.channel === channel);
    if (!n?.thread.limit) return;
    const { limit: _limit, ...thread } = n.thread;
    this.sent.add(requestId);
    this.deps.setThread(n.id, { ...thread, owed: [...thread.owed, requestId] });
  }

  /** A thread that a stop reached is not sent on after the limit resets. */
  skipsContinue(channel: string): boolean {
    return Boolean(this.nodes().find((x) => x.channel === channel)?.thread.stopped);
  }

  /**
   * After a restart: a turn that was owed has no run behind it now, so it is interrupted. Nothing
   * starts it again: the parent gets the report once and decides. Call it when the workspaces are loaded.
   */
  recover(): void {
    const live = this.liveMap();
    const at = Date.now();
    for (const n of this.nodes()) {
      if (!n.thread.owed.length || live.has(n.channel)) continue;
      this.deps.setThread(n.id, { ...n.thread, owed: [], outcome: { state: 'interrupted', summary: 'Beluga stopped during this turn, so the turn did not finish. Beluga did not start it again. Use thread_message to continue it.', at, delivered: Boolean(n.thread.stopped) } });
    }
    this.releaseLimits();
    this.delivery.recover();
    // Threads on other places go on being followed after a restart (BLG-1683).
    this.away.start();
  }

  stop(): void {
    this.away.stopTimer();
    this.offAction();
    this.delivery.stop();
    for (const w of [...this.waiters]) w.end();
  }

  // ------------------------------------------------------------------ thread_start

  private start(parent: string, input: ThreadStartInput, reached: () => boolean, member: string | undefined, view?: RunView): Promise<string> {
    if (!input.key) return this.startNow(parent, input, reached, member);
    const existing = this.nodes().find((n) => n.thread.parent === parent && n.thread.key === input.key && view?.sees(n.channel) !== false);
    if (existing) return Promise.resolve(`This key already has thread "${existing.id}". Beluga started no second run. Use thread_status to see its state.`);
    const slot = `${parent}\0${input.key}`;
    const running = this.starting.get(slot);
    if (running) return running;
    const job = this.startNow(parent, input, reached, member).finally(() => this.starting.delete(slot));
    this.starting.set(slot, job);
    return job;
  }


  /** A sentinel's thread that names no agent or model runs with what its owner chose for its work, while that is here. */
  private withItsChoice(parent: string, input: ThreadStartInput): ThreadStartInput {
    const its = input.agent || input.model ? undefined : this.deps.sentinelStarts?.(parent);
    if (!its || !(its.runtime || its.model || its.effort)) return input;
    const effort = EFFORTS.find((e) => e === its.effort);
    const agent = { runtime: its.runtime ?? chosenAgent(this.deps.store.getState().prefs).runtime, ...(its.model ? { model: its.model } : {}), ...(effort ? { effort } : {}) };
    try {
      this.resolveAgent({ channel: parent }, agent.runtime, agent.model, agent.effort);
      return { ...input, agent };
    } catch {
      return input;
    }
  }

  private async startNow(parent: string, call: ThreadStartInput, reached: () => boolean, member: string | undefined): Promise<string> {
    const from = this.parentOf(parent);
    const input = this.withItsChoice(parent, call);
    const plan = this.planFor(parent, input.plan);
    const where = this.resolveWhere(parent, from, input);
    // On another computer or a factory (BLG-1667): started there, the way a chat starts there.
    const there = awayPlace(this.deps.places, input);
    if (there) {
      const model = input.model ?? input.agent?.model;
      const base = input.agent ? { runtime: input.agent.runtime, label: input.agent.runtime } : chosenAgent(this.deps.store.getState().prefs);
      const agent = input.agent || model ? ({ ...base, ...(model ? { model } : {}) } as AgentRef) : undefined;
      const title = input.title?.trim() || input.task.replace(/\s+/g, ' ').trim().slice(0, 60);
      const t = await startAwayThread(this.deps.places!, there, { parent, task: input.task, projectId: where.projectId, title, prompt: threadTaskPrompt(from.title, input.task), ...(agent ? { agent } : {}), readOnly: where.kind === 'read' });
      this.away.add(t);
      return awayStartedWords(t);
    }
    // `model` alone: your default agent with that model.
    const asked = input.agent ?? (input.model ? { runtime: chosenAgent(this.deps.store.getState().prefs).runtime } : undefined);
    const agent = asked ? this.resolveAgent({ channel: parent, project: where.projectId }, asked.runtime, input.model ?? asked.model, asked.effort) : undefined;
    this.checkLimits(from.root, from.depth + 1);
    const requestId = randomUUID();
    // On its way from now: the record that owes it is saved before its first message goes.
    this.sent.add(requestId);
    const thread: ThreadRecord = {
      parent,
      parentTitle: from.title,
      root: from.root,
      depth: from.depth + 1,
      task: input.task,
      by: requestId,
      startedAt: Date.now(),
      ...(member !== undefined ? { actsFor: member } : {}),
      owed: [requestId],
      ...(input.key ? { key: input.key } : {}),
      ...(where.kind === 'read' ? { readOnly: true as const } : {}),
    };
    // A worktree thread of a worktree chat in the same project starts on that chat's branch (BLG-1614): it sees the parent's commits, and its own merge back holds only its work.
    const base = where.kind === 'worktree' ? (input.base ?? parentBranch(from.ws, where.projectId)) : undefined;
    const given = input.title?.trim();
    const title = given || input.task.replace(/\s+/g, ' ').trim().slice(0, 60);
    this.reserved.set(from.root, (this.reserved.get(from.root) ?? 0) + 1);
    let child: Workspace | undefined;
    try {
      child = where.kind === 'read' ? await this.deps.newChat(where.projectId, title, { ...(where.dir ? { dir: where.dir } : {}), ...(given ? {} : { titleFrom: input.task }), thread }) : await this.deps.newWorktree(where.projectId, title, { ...(base ? { base } : {}), ...(agent ? { agent } : {}), thread });
    } finally {
      this.reserved.set(from.root, (this.reserved.get(from.root) ?? 1) - 1);
      if (!child) this.sent.delete(requestId);
    }
    if (!child) throw new Error(where.kind === 'read' ? 'Beluga could not make the chat. Try again.' : `Beluga could not make the worktree. Check that ${base ? `base "${base}"` : 'the project'} is correct, then try again.`);
    // A person's Stop landed while the chat was being made: the chat stays, with no work in it.
    if (reached()) {
      this.deps.setThread(child.id, { ...thread, owed: [], stopped: { by: 'person', at: Date.now() }, outcome: { state: 'stopped', summary: 'A person stopped the parent before this thread began.', at: Date.now(), delivered: true } });
      throw new Error(RUN_STOPPED);
    }
    // Its chat was archived or deleted while it was being made, so no family held it: it starts nothing, and goes too.
    if (parent.startsWith(WS) && (await this.deps.goWith?.(child.id, parent.slice(WS.length)))) throw new Error(CHAT_WENT);
    if (agent && where.kind === 'read') this.deps.setAgent(child.id, agent);
    this.deps.followPick(child.id, parent);
    if (input.agent?.effort) this.deps.setEffort(child.id, input.agent.effort);
    const channel = `${WS}${child.id}`;
    if (plan) this.deps.store.dispatch({ type: 'plan_mode', channel, on: true });
    this.send(threadTaskPrompt(from.title, this.handed(input.task, parent, channel, true), where.kind === 'worktree'), channel, requestId, false, input.task, member);
    const harness = agent?.label ?? 'your default agent';
    return `Started thread "${child.id}" (${harness}, ${where.kind === 'read' ? 'read-only chat' : `worktree ${child.branch ?? child.name}`}${plan ? ', plan mode' : ''}). Its result comes back to this chat when its turn ends${base && !input.base ? `, and its commits are merged into this chat's branch ${base}` : ''}. You can end your turn now.`;
  }

  /** A finished thread's work, brought back to its parent's worktree when it is one. */
  private carryOf(n: ThreadNode): Promise<ThreadWork | undefined> {
    const child = this.deps.find(n.id);
    if (!child || n.thread.readOnly || child.kind !== 'worktree' || !this.deps.carry) return Promise.resolve(undefined);
    const parent = n.thread.parent.startsWith(WS) ? this.deps.find(n.thread.parent.slice(WS.length)) : undefined;
    const state = n.thread.outcome?.state;
    const hold = state && state !== 'done' ? `the thread's turn ended as ${state}, so Beluga did not merge its work` : undefined;
    return this.deps.carry(child, parent?.kind === 'worktree' ? parent : undefined, () => this.liveMap().has(n.thread.parent), hold);
  }

  private parentOf(channel: string): ThreadParent {
    if (isAssistant(channel)) return { title: ASSISTANT_TITLE, root: channel, depth: 0 };
    const sentinel = this.deps.sentinelChat?.(channel);
    if (sentinel) return { title: sentinel.title, root: channel, depth: 0, ...(sentinel.projectId ? { projectId: sentinel.projectId } : {}) };
    const ws = this.deps.find(channel.slice(WS.length));
    if (!ws) throw new Error('This chat is not in Beluga any more. Start the thread from another chat.');
    return { title: ws.name, root: ws.thread?.root ?? channel, depth: ws.thread?.depth ?? 0, ws };
  }

  private resolveAgent(at: RunsFor, runtime: string, model?: string, effort?: Effort): AgentRef {
    const state = this.deps.store.getState();
    const available = state.runtimes.filter((r) => r.available).map((r) => r.id);
    const choice = state.runtimes.find((r) => r.id === runtime);
    if (!choice && state.runtimes.length) throw new Error(`There is no agent runtime "${runtime}". Use one of: ${available.join(', ')}.`);
    const agent: AgentRef = { runtime: runtime as AgentRef['runtime'], label: choice?.label ?? runtime, ...(model ? { model } : {}) };
    if (choice && !choice.available) throw new Error(`${choice.label} cannot run on ${THIS_COMPUTER}: ${choice.why ?? choice.fix ?? 'it is not set up'}. Use one of: ${available.join(', ')}.`);
    const models = this.modelsOf(runtime, at);
    const picked = models.find((m) => m.value === model);
    const usable = (): string => models.filter((m) => !m.why).map((m) => m.value).join(', ') || 'none now';
    // A local model has no default: its value names the endpoint it runs on.
    if (!model && runtime === LOCAL_RUNTIME) throw new Error(`${agent.label} needs a model. Use one of: ${usable()}.`);
    if (model && models.length && !picked) throw new Error(`${agent.label} has no model "${model}". Use one of: ${usable()}.`);
    if (picked?.why) throw new Error(`Model "${model}" cannot run now: ${picked.why}`);
    if (!this.deps.runsAgent(agent)) throw new Error(`${agent.label} cannot run on ${THIS_COMPUTER}${model ? ` with model "${model}"` : ''}. Use one of: ${available.join(', ')}.`);
    const efforts = picked?.efforts;
    if (effort && efforts?.length && !efforts.includes(effort)) throw new Error(`Model "${model}" has no effort "${effort}". Use one of: ${efforts.join(', ')}.`);
    return agent;
  }

  /** A runtime's models: those of the subscription it runs on there (a thread follows its parent's pick, else its project's), its own list, or (Claude) the ones Claude Code gave. */
  private modelsOf(runtime: string, at: RunsFor): ReadonlyArray<{ readonly value: string; readonly why?: string; readonly efforts?: readonly string[] }> {
    const state = this.deps.store.getState();
    const own = subscribedModels(state, at, runtime) ?? state.runtimes.find((r) => r.id === runtime)?.models;
    return own ?? (runtime === 'claude' ? state.models : []);
  }

  private planFor(parent: string, asked: boolean | undefined): boolean {
    const parentPlans = this.deps.store.getState().planMode[parent] === true;
    if (parentPlans && asked === false) throw new Error('This chat is in plan mode, so its threads must also be in plan mode. Remove plan=false, or leave plan mode first.');
    return parentPlans || asked === true;
  }

  private resolveWhere(parent: string, from: ThreadParent, input: ThreadStartInput): { readonly kind: 'worktree' | 'read'; readonly projectId: string; readonly dir?: string } {
    const kind = input.where ?? 'worktree';
    if (kind === 'read' && input.base) throw new Error('A read-only chat has no base. Remove base, or use where=worktree.');
    if (kind === 'worktree' && from.ws?.thread?.readOnly) throw new Error('This chat is a read-only thread, so it cannot start a worktree thread. Beluga started nothing. Use where=read to start a read-only thread.');
    const projects = this.deps.projects().filter((p) => p.root);
    const names = (): string => projects.map((p) => p.name).join(', ') || 'none';
    const named = input.project ? projects.find((p) => p.name === input.project || p.id === input.project) : undefined;
    if (input.project && !named) throw new Error(`There is no project "${input.project}". Use one of: ${names()}.`);
    if (named) return { kind, projectId: named.id, ...(kind === 'read' && from.ws?.projectId === named.id ? { dir: from.ws.path } : {}) };
    // A sentinel's own chat: its project, when it has one.
    const home = from.projectId ? projects.find((p) => p.id === from.projectId) : undefined;
    if (home) return { kind, projectId: home.id };
    if (!from.ws) throw new Error(`A thread from ${from.title} needs a project. Set project to one of: ${names()}.`);
    if (from.ws.projectId === CHATS_PROJECT && kind === 'worktree') throw new Error(`This chat has no project, so a worktree needs one. Set project to one of: ${names()}, or use where=read.`);
    return { kind, projectId: from.ws.projectId, ...(kind === 'read' ? { dir: from.ws.path } : {}) };
  }

  private checkLimits(root: string, childDepth: number): void {
    const nodes = this.nodes();
    const live = this.liveMap();
    const running = (n: ThreadNode): boolean => live.has(n.channel);
    const held = this.reserved.get(root) ?? 0;
    const allHeld = [...this.reserved.values()].reduce((a, b) => a + b, 0);
    const tree = nodes.filter((n) => n.thread.root === root);
    const problem = threadLimitProblem(
      {
        childDepth,
        treeRunning: tree.filter(running).length + held,
        treeLive: tree.filter((n) => !this.deps.find(n.id)?.archived).length + held,
        macRunning: nodes.filter(running).length + allHeld,
      },
      this.deps.store.getState().prefs.threadLimits,
    );
    if (problem) throw new Error(problem);
  }

  // ------------------------------------------------------------------ thread_status

  private async status(caller: string, input: { readonly id?: string; readonly waitSec?: number }, view?: RunView): Promise<string> {
    const target = input.id ? this.need(caller, input.id, view) : undefined;
    const seen = (n: ThreadNode): boolean => view?.sees(n.channel) !== false;
    this.settleStale();
    let waited: 'ended' | 'timeout' | undefined;
    if (input.waitSec) waited = await this.waitFor(input.waitSec * 1000, () => (input.id ? this.waitOver(this.node(input.id)) : this.anyWaitOver(caller, seen)));
    const claimed = new Set<string>();
    // A wait hands the results it found to the caller, so they are not delivered again.
    // So does a read while a person's terminal holds the parent: the reader is the one that has them now.
    // They can lose sight of it during the wait.
    if (target && view) this.need(caller, target.id, view);
    for (const n of target ? [this.node(target.id)] : subtree(this.nodes(), caller).filter(seen)) if (n && (waited === 'ended' || this.deps.terminalDriving(n.thread.parent)) && this.claim(n)) claimed.add(n.id);
    if (target) return JSON.stringify({ ...this.view(this.node(target.id) ?? target, true), ...(waited ? { waited } : {}) });
    const live = this.liveMap();
    return JSON.stringify({
      threads: subtree(this.nodes(), caller).filter(seen).map((n) => this.view(n, claimed.has(n.id), live.get(n.channel))),
      ...(this.away.under(caller).length ? { elsewhere: awayStatusLines(this.away.under(caller)) } : {}),
      agents: this.deps.store.getState().runtimes.filter((r) => r.available).map((r) => ({ runtime: r.id, label: r.label, models: this.modelsOf(r.id, { channel: caller }).filter((m) => !m.why).map((m) => m.value), canSteer: this.deps.canSteer(r.id) })),
      ...(waited ? { waited } : {}),
    });
  }

  private view(n: ThreadNode, withAnswer: boolean, live: ThreadLive | undefined = this.liveMap().get(n.channel)): Record<string, unknown> {
    const ws = this.deps.find(n.id);
    const answer = withAnswer && n.thread.outcome ? capSummary(n.thread.outcome.summary) : undefined;
    const state = deriveThreadState(n.thread, live);
    const asks = state === 'needs_you' ? threadAsks(this.deps.store.getState(), n.channel) : [];
    return {
      id: n.id,
      title: ws?.name ?? n.id,
      parent: n.thread.parent,
      depth: n.thread.depth,
      state,
      ...(asks.length ? { asks } : {}),
      agent: ws?.agent?.runtime ?? 'default',
      ...(ws?.model ? { model: ws.model } : {}),
      task: n.thread.task.slice(0, 400),
      startedAt: n.thread.startedAt,
      ...(n.thread.outcome ? { endedAt: n.thread.outcome.at } : {}),
      ...(ws?.archived ? { archived: true } : {}),
      ...(n.thread.readOnly ? { readOnly: true } : {}),
      ...(n.thread.limit ? { resumesAt: n.thread.limit.at } : {}),
      ...(answer ? { answer: answer.text, ...(answer.cut ? { answerCut: true } : {}) } : {}),
    };
  }

  private waitFor(ms: number, over: () => boolean): Promise<'ended' | 'timeout'> {
    return new Promise((resolve) => {
      if (over()) return resolve('ended');
      const finish = (how: 'ended' | 'timeout'): void => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve(how);
      };
      const waiter: Waiter = { check: () => over() && finish('ended'), end: () => finish('timeout') };
      const timer = setTimeout(() => finish('timeout'), ms);
      timer.unref?.();
      this.waiters.add(waiter);
    });
  }

  private waitOver(n: ThreadNode | undefined): boolean {
    return !n || !STILL_WORKING.includes(deriveThreadState(n.thread, this.liveMap().get(n.channel)));
  }

  /** A wait with no id ends on the first result not yet delivered, on needs_you, or when nothing is left working. */
  private anyWaitOver(caller: string, seen: (n: ThreadNode) => boolean): boolean {
    const live = this.liveMap();
    const under = subtree(this.nodes(), caller).filter(seen);
    if (!under.some((n) => live.has(n.channel))) return true;
    return under.some((n) => live.get(n.channel)?.needsYou || isReportable(n.thread));
  }

  private claim(n: ThreadNode): boolean {
    if (!isReportable(n.thread)) return false;
    this.deps.setThread(n.id, { ...n.thread, outcome: { ...n.thread.outcome!, delivered: true } });
    return true;
  }

  // ------------------------------------------------------------------ thread_message

  private message(caller: string, input: { readonly id: string; readonly text: string; readonly mode?: 'queue' | 'steer' }, member: string | undefined, view?: RunView): string | Promise<string> {
    const n = this.need(caller, input.id, view, 'session.submit');
    const ws = this.deps.find(n.id);
    // Archived: Beluga restores it first (with the threads that went with it), as the app's Restore does.
    if (ws?.archived) {
      this.need(caller, input.id, view, 'workspaces.restore');
      return this.restoreThen(n.id, () => this.message(caller, input, member, view));
    }
    const steer = input.mode === 'steer';
    if (steer && !this.deps.canSteer(ws?.agent?.runtime)) throw new Error(`${ws?.agent?.label ?? 'This agent'} cannot steer. Use mode "queue": it reads the message when its turn ends.`);
    const requestId = randomUUID();
    this.deps.markSentinel?.(n.id);
    const { stopped: _stopped, ...thread } = n.thread;
    this.deps.setThread(n.id, { ...thread, owed: [...n.thread.owed, requestId] });
    this.send(threadMessagePrompt(n.thread.parentTitle, this.handed(input.text, caller, n.channel, true), steer), n.channel, requestId, steer, input.text, member);
    return steer ? `Steered into thread "${n.id}": its agent gets the message now.` : `Queued for thread "${n.id}": its agent reads the message when its current turn ends. The result comes back to this chat.`;
  }

  private handed(text: string, from: string, to: string, asks = false): string {
    return this.deps.handed?.(text, from, to, asks) ?? text;
  }

  private async restoreThen(id: string, then: () => string | Promise<string>): Promise<string> {
    const restore = this.deps.restore;
    if (!restore) throw new Error(`Thread "${id}" is archived, and Beluga cannot restore it here. A person must restore it before it can take a message.`);
    try {
      await restore(id);
    } catch (err) {
      throw new Error(`Thread "${id}" is archived, and Beluga could not restore it: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (this.deps.find(id)?.archived) throw new Error(`Thread "${id}" is still archived. Beluga could not restore it.`);
    return then();
  }

  // ------------------------------------------------------------------ thread_archive, thread_delete

  /** Archive a thread under `caller`, with the threads under it: nothing is lost, and thread_message brings it back. */
  private async archiveThread(caller: string, input: { readonly id: string }, view?: RunView): Promise<string> {
    const n = this.need(caller, input.id, view, 'workspaces.archive');
    if (!this.deps.archive) throw new Error('Archiving a thread needs the Beluga app.');
    if (this.deps.find(n.id)?.archived) return `Thread "${n.id}" is archived already.`;
    if (!(await this.deps.archive(n.id, caller))) throw new Error(`Beluga could not archive thread "${n.id}". Call thread_status to see its state.`);
    return `Archived thread "${n.id}" and the threads under it. Its branch, chat and uncommitted work are kept. thread_message restores it.`;
  }

  /**
   * Delete a thread under `caller` for good, with the threads under it. Work a delete would lose (its
   * uncommitted files, commits pushed nowhere, its threads' too) stops it, unless `discard`.
   */
  private async removeThread(caller: string, input: { readonly id: string; readonly discard?: boolean }, view?: RunView): Promise<string> {
    const n = this.need(caller, input.id, view, 'workspaces.remove');
    if (!this.deps.remove) throw new Error('Deleting a thread needs the Beluga app.');
    const under = familyIds(this.deps.projects().flatMap((p) => p.workspaces), n.id);
    if (!input.discard) await this.checkLoss(n.id);
    if (!(await this.deps.remove(n.id, input.discard ? under : [], caller))) throw new Error(`Beluga did not delete thread "${n.id}": a thread under it has work that would be lost, or it could not go. Archive it instead, or call again with discard: true.`);
    return `Deleted thread "${n.id}"${under.length ? ` and the ${under.length} thread${under.length === 1 ? '' : 's'} under it` : ''} for good.`;
  }

  /** Refuses a delete of a worktree thread that would lose work, or whose work Beluga cannot check. */
  private async checkLoss(id: string): Promise<void> {
    if (this.deps.find(id)?.kind !== 'worktree' || !this.deps.deleteLoss) return;
    const loss = await this.deps.deleteLoss(id).catch(() => undefined);
    if (loss && !loss.files && !loss.unpushed) return;
    const what = loss ? [loss.files ? `${loss.files} uncommitted file${loss.files === 1 ? '' : 's'}` : '', loss.unpushed ? `${loss.unpushed} commit${loss.unpushed === 1 ? '' : 's'} pushed nowhere` : ''].filter(Boolean).join(' and ') : 'work Beluga could not check';
    throw new Error(`Thread "${id}" has ${what}, which a delete would lose. Beluga deleted nothing. Archive it instead (nothing is lost), merge it first, or call again with discard: true.`);
  }

  // ------------------------------------------------------------------ thread_stop

  private stopThreads(caller: string, input: { readonly id: string; readonly reason?: string }, view?: RunView): string {
    const target = this.need(caller, input.id, view, 'threads.stop');
    const { stopped, ended } = this.stopNodes([...stopOrder(this.nodes(), target.channel), target], 'agent', input.reason);
    return `Stopped ${stopped} thread${stopped === 1 ? '' : 's'}.${ended ? ` ${ended} already ended.` : ''} To continue one, use thread_message.`;
  }

  /** Stop each of `order`, each on its own: a failure on one does not end the walk. `by` already knows, so nothing is owed to it. */
  private stopNodes(order: readonly ThreadNode[], by: 'person' | 'agent', reason: string | undefined): { readonly stopped: number; readonly ended: number } {
    const live = this.liveMap();
    const who = by === 'agent' ? 'Stopped by the parent agent' : 'Stopped by a person, with its parent chat';
    const at = Date.now();
    let stopped = 0;
    let ended = 0;
    for (const n of order) {
      const running = live.has(n.channel);
      if (!running && !n.thread.owed.length && !n.thread.limit && deriveThreadState(n.thread) !== 'queued') {
        ended++;
        continue;
      }
      try {
        const { limit: _limit, ...rest } = n.thread;
        const mark = { ...rest, stopped: { by, at } };
        // Nothing is running, so no final event comes: the outcome is written now.
        this.deps.setThread(n.id, running ? mark : { ...mark, owed: [], outcome: { state: 'stopped', summary: reason ?? `${who}.`, at, delivered: true } });
        if (running) this.deps.stopRun(n.channel);
        this.deps.store.dispatch({ type: 'system', channel: n.channel, level: 'info', text: by === 'agent' && reason ? `${who}: ${reason.slice(0, 500)}` : `${who}.` });
        stopped++;
      } catch {
        // The next thread still stops. This one's state says what it is.
      }
    }
    return { stopped, ended };
  }

  // ------------------------------------------------------------------ helpers

  private send(prompt: string, channel: string, requestId: string, urgent: boolean, shown: string, member: string | undefined): void {
    this.sent.add(requestId);
    this.deps.ask(prompt, channel, requestId, { urgent, shown, member });
  }

  /**
   * The thread `id`, if it is under `caller`. A chat reaches only the threads under it. On a factory
   * (`view`), one that the run can't see is not under it, and `does` needs the member's right to it and to
   * the threads under it, which go with it.
   */
  private need(caller: string, id: string, view?: RunView, does?: RunMethod): ThreadNode {
    const bare = id.startsWith(WS) ? id.slice(WS.length) : id;
    const nodes = this.nodes();
    const n = nodes.find((x) => x.id === bare);
    if (!n || !isDescendant(nodes, caller, bare) || view?.sees(n.channel) === false) throw new Error(`Thread "${id}" is not under this chat. A chat can reach only its own threads. Call thread_status with no id to list them. To archive, restore or delete another chat or worktree of the user, use archive_chat, restore_chat or delete_chat.`);
    for (const t of view && does ? [n, ...(does === 'session.submit' ? [] : subtree(nodes, n.channel))] : []) {
      if (!view!.sees(t.channel)) throw new Error(hiddenGoes(this.deps.find(n.id)?.name ?? n.id));
      const why = view!.refuses(does!, t.id);
      if (why) throw new Error(why);
    }
    return n;
  }

  private node(id: string | undefined): ThreadNode | undefined {
    return this.nodes().find((n) => n.id === id);
  }

  private nodes(): ThreadNode[] {
    return this.deps.projects().flatMap((p) => p.workspaces.flatMap((w) => (w.thread ? [{ id: w.id, channel: `${WS}${w.id}`, thread: w.thread }] : [])));
  }

  /** The turns working now, by channel: from the log, or sent and not there yet. */
  private liveMap(): Map<string, ThreadLive> {
    const state = this.deps.store.getState();
    const self = this.deps.selfId();
    const live = new Map<string, ThreadLive>();
    for (const l of state.log) {
      if (l.type !== 'agent' || l.owner !== self || !isRunning(l.status)) continue;
      const needsYou = l.status === 'awaiting_approval' || state.approvals.some((a) => a.channel === l.channel) || state.questions.some((q) => q.channel === l.channel);
      live.set(l.channel, { run: l.status === 'queued' ? 'queued' : 'running', ...(needsYou ? { needsYou } : {}) });
    }
    for (const n of this.nodes()) if (!live.has(n.channel) && n.thread.owed.some((id) => this.sent.has(id))) live.set(n.channel, { run: 'queued' });
    return live;
  }

  private placeOf(parent: string): ParentPlace {
    // With agentThreads off, results wait on the child's record until the switch is on again.
    if (!this.deps.store.getState().prefs.agentThreads) return 'held';
    // A parent whose newest run stopped on your usage limit would hit it again: its next turn's end brings them.
    if (this.onLimit(parent)) return 'held';
    if (isAssistant(parent)) return this.deps.hasMacChat(parent) ? 'here' : 'gone';
    if (isSentinelChat(parent)) return this.deps.sentinelChat?.(parent) ? 'here' : 'gone';
    const ws = parent.startsWith(WS) ? this.deps.find(parent.slice(WS.length)) : undefined;
    if (!ws) return 'gone';
    // A thread that was stopped stays stopped: a child's result does not start it again.
    return ws.archived || ws.thread?.stopped || this.deps.leaving?.(ws.id) || this.deps.terminalDriving(parent) ? 'held' : 'here';
  }

  private onLimit(channel: string): boolean {
    const state = this.deps.store.getState();
    return limitStops(state.log.filter((l) => l.channel === channel), state.selfId).length > 0;
  }

  /** A wake of a parent that is a thread itself is an agent's turn, so its answer goes up the chain. */
  private owe(channel: string, requestId: string): void {
    const ws = channel.startsWith(WS) ? this.deps.find(channel.slice(WS.length)) : undefined;
    if (!ws?.thread) return;
    this.sent.add(requestId);
    this.deps.setThread(ws.id, { ...ws.thread, owed: [...ws.thread.owed, requestId] });
  }

  private onAction(action: Action): void {
    if (action.type === 'agent_event') this.settle(action);
    if (action.type === 'agent_event' && isFinal(action.event)) this.settleStale();
    this.delivery.onAction(action);
    // agentThreads turned on: the results held while it was off go to their parents, in one wake each.
    if (action.type === 'prefs' && action.prefs.agentThreads) this.delivery.recover();
    // Auto-continue turned off for a waiting thread: its limit is the result now.
    if (action.type === 'prefs') this.releaseLimits();
    for (const w of [...this.waiters]) w.check();
  }

  /** A turn of yours ended in a thread's chat: its outcome goes on the record at once. */
  private settle(action: Extract<Action, { type: 'agent_event' }>): void {
    if (action.owner !== this.deps.selfId() || !action.channel?.startsWith(WS)) return;
    const end = threadEndOf(action.event, action.text);
    if (!end) return;
    const id = action.channel.slice(WS.length);
    const thread = this.deps.find(id)?.thread;
    // Messages read mid-turn end with this turn: their owed entries settle now, with its answer. So does
    // any other owed request whose card here ended already: nothing comes for it any more.
    const log = this.deps.store.getState().log;
    const ending = new Set([action.requestId, ...(thread?.owed ?? []).filter((r) => requestEnd(log, action.channel!, r) !== undefined)]);
    for (const r of ending) this.sent.delete(r);
    if (!thread) return;
    // A thread waiting on the limit still owes its parent a result, whatever turn ends there next.
    const owedTurn = thread.owed.some((r) => ending.has(r)) || thread.limit !== undefined;
    const by = thread.stopped?.by;
    const { limit: _limit, ...open } = thread;
    const resumeAt = owedTurn && !by ? this.limitResume(action.channel, action.text, action.ts) : undefined;
    if (resumeAt !== undefined) {
      this.deps.setThread(id, { ...open, owed: thread.owed.filter((r) => !ending.has(r)), limit: { at: resumeAt, summary: this.handed(end.summary, action.channel, thread.parent) } });
      return;
    }
    // Owed: the parent gets it, unless its side stopped it, or a person's Stop on the tree did (written before the final event, also when the turn just ended by itself). A person's turn: nothing new is owed, and a result on its way stays on its way.
    const delivered = owedTurn ? by === 'person' || (end.state === 'stopped' && by === 'agent') : (thread.outcome?.delivered ?? true);
    const actsFor = this.deps.actedFor?.(action.requestId);
    // A turn that ended on its own means someone carried the thread on: the old stop no longer holds.
    const { stopped: _stopped, ...rest } = open;
    const next: ThreadRecord = {
      ...(end.state === 'stopped' ? open : rest),
      owed: thread.owed.filter((r) => !ending.has(r)),
      outcome: { state: end.state, summary: this.handed(end.summary, action.channel, thread.parent), at: action.ts, delivered, ...(actsFor !== undefined ? { actsFor } : {}) },
      ...(end.state === 'stopped' && !by ? { stopped: { by: 'person' as const, at: action.ts } } : {}),
    };
    this.deps.setThread(id, next);
    if (isReportable(next)) this.delivery.resultSaved(next.parent);
  }

  /**
   * Owed turns that no run works on and no request carries any more (a final event that never came, a
   * restart's leftovers): settled now, so the record, thread_status and the screens agree. Else the
   * daemon says interrupted while the Mac, which can't see what is on its way, says Queued for good.
   */
  private settleStale(): void {
    const owing = this.nodes().filter((n) => n.thread.owed.length);
    if (!owing.length) return;
    const live = this.liveMap();
    const log = this.deps.store.getState().log;
    const now = Date.now();
    for (const n of owing) {
      if (live.has(n.channel)) continue;
      const next = settleStale(n.thread, (id) => requestEnd(log, n.channel, id), now);
      this.deps.setThread(n.id, next);
      if (isReportable(next)) this.delivery.resultSaved(next.parent);
    }
  }

  /** When a turn that stopped on your usage limit is sent on by the auto-continue: only with a known reset and the auto-continue on for that chat. */
  private limitResume(channel: string, text: string, stoppedAt: number): number | undefined {
    const failure = decodeFailure(text);
    if (failure?.kind !== 'usage_limit' || failure.resetsAt === undefined) return undefined;
    const at = limitResumeAt(failure, stoppedAt);
    return autoContinueFor(this.deps.store.getState().prefs, channel, at, Date.now()).kind === 'scheduled' ? at : undefined;
  }

  /** Threads waiting on the limit that the auto-continue will not send on any more (off, or too late): the limit is their result. */
  private releaseLimits(): void {
    const prefs = this.deps.store.getState().prefs;
    const now = Date.now();
    for (const n of this.nodes()) {
      const limit = n.thread.limit;
      if (!limit || autoContinueFor(prefs, n.channel, limit.at, now).kind === 'scheduled') continue;
      const { limit: _limit, ...thread } = n.thread;
      const next: ThreadRecord = { ...thread, outcome: { state: 'failed', summary: limit.summary, at: now, delivered: false } };
      this.deps.setThread(n.id, next);
      if (isReportable(next)) this.delivery.resultSaved(next.parent);
    }
  }
}

const isFinal = (event: string): boolean => event === 'done' || event === 'error' || event === 'denied';

/** The parent's own branch, when it is a git worktree in the project the thread works in. */
function parentBranch(ws: Workspace | undefined, projectId: string): string | undefined {
  return ws?.kind === 'worktree' && ws.projectId === projectId && ws.branch && !ws.plasticTask ? ws.branch : undefined;
}
