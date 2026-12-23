import type { AppState } from '../../../../src/core/store.js';
import { type ThreadNode, stopOrder } from '../../../../src/core/threads/model.js';
import { type AgentRef, defaultAgentOf } from '../../../../src/protocol.js';
import { type AgentMark, agentMark } from '../../../../src/shared/agent-marks.js';
import { span } from '../../../../src/shared/clock.js';
import { resetWords } from '../../../../src/shared/run-failure.js';
import { agentName } from '../../../../src/shared/agent-label.js';
import { type AwayThread, THREAD_WORDS, type ThreadState, isThreadWorking } from '../../../../src/shared/threads.js';
import { type ThreadFamilyParent, mixedHarnesses, threadParent, threadRank, threadStateOf, threadStateWithin } from '../../../../src/ui/thread-tree.js';
import { activityOf } from '../../../../src/ui/workspace-models.js';
import { issueForWorkspace } from '../../../../src/core/board/model.js';
import type { Workspace } from '../../../../src/workspaces/types.js';
import { type SubAgent, agentTitle } from '../claude-code/subagents-model.js';

/**
 * Child threads in the Mac app: which chat holds which, and how each one is doing. A child is a
 * normal workspace chat with a thread record on it; the daemon keeps the record. Pure: no React.
 */

export { THREAD_WORDS, isThreadWorking } from '../../../../src/shared/threads.js';
export { type ThreadFamilyParent, mixedHarnesses, threadStateOf } from '../../../../src/ui/thread-tree.js';

const WS = 'ws:';

export type ThreadFamilySource = Pick<AppState, 'prefs' | 'self' | 'projects' | 'log' | 'approvals' | 'questions' | 'plans' | 'board' | 'assistant'> & Partial<Pick<AppState, 'awayThreads'>>;

/**
 * One line of the Threads panel: a child thread, or a native sub-agent (it has no Stop). A worktree
 * the chat started (task_start) is only in the strip above the chat's box, never in the panel.
 */
export interface ThreadFamilyRow {
  readonly kind: 'thread' | 'agent' | 'worktree';
  readonly id: string;
  readonly title: string;
  readonly state: ThreadState;
  readonly mark: AgentMark;
  /** Its harness's runtime: a native sub-agent has its parent's. */
  readonly runtime: AgentRef['runtime'];
  readonly agent: string;
  readonly model?: string;
  /** When its current turn began. */
  readonly since: number;
  readonly endedAt?: number;
  /** Waiting on your usage limit: when Beluga's auto-continue sends it on. */
  readonly resumesAt?: number;
  /** A thread on another place (BLG-1683): where, and its chat there (the row opens it there). */
  readonly away?: { readonly place: string; readonly placeName: string; readonly worktree: string };
}

/** A chat's one line for a thread it started. */
export interface ThreadStart {
  readonly id: string;
  readonly title: string;
  readonly ts: number;
  readonly mark: AgentMark;
  readonly agent: string;
  /** It has no page to open now. */
  readonly archived?: true;
}

export interface ThreadFamilyView {
  readonly parent?: ThreadFamilyParent;
  readonly rows: readonly ThreadFamilyRow[];
  readonly running: number;
  /** Every working thread under this chat, each after its own children: the order Stop all goes in. */
  readonly stoppable: readonly string[];
}

/** The panel of one chat: its parent, its children and sub-agents. Undefined: it has neither, or threads are off. */
export function threadFamilyView(state: ThreadFamilySource, ws: Workspace, agents: readonly SubAgent[]): ThreadFamilyView | undefined {
  if (!state.prefs.agentThreads) return undefined;
  const live = state.projects.flatMap((p) => p.workspaces).filter((w) => !w.archived);
  const channel = `${WS}${ws.id}`;
  const children = live.filter((w) => w.thread?.parent === channel);
  const away = (state.awayThreads ?? []).filter((t) => t.parent === channel);
  if (!ws.thread && !children.length && !agents.length && !away.length) return undefined;
  const rows = orderRows([...children.map((w) => threadFamilyRow(state, w)), ...away.map((t) => awayFamilyRow(state, t)), ...agents.map((sub) => agentFamilyRow(state, ws, sub))]);
  const nodes = live.flatMap((w): ThreadNode[] => (w.thread ? [{ id: w.id, channel: `${WS}${w.id}`, thread: w.thread }] : []));
  const byId = new Map(live.map((w) => [w.id, w]));
  const parent = ws.thread ? threadParent(state, ws, byId) : undefined;
  return {
    ...(parent ? { parent } : {}),
    rows,
    running: rows.filter((r) => isThreadWorking(r.state)).length,
    stoppable: [...stopOrder(nodes, channel).map((n) => n.id).filter((id) => isThreadWorking(threadStateOf(state, byId.get(id)!) ?? 'done')), ...away.filter((t) => t.state === 'running' && !t.stopped).map((t) => t.id)],
  };
}

/**
 * The info bar's list of a chat's sub-agents with threads off: no threads, no parent, only its
 * sub-agents (done ones too: the sidebar drops them once they finish). Undefined: it has none.
 */
export function subAgentsView(state: Pick<ThreadFamilySource, 'self'>, ws: Pick<Workspace, 'agent'>, agents: readonly SubAgent[]): ThreadFamilyView | undefined {
  if (!agents.length) return undefined;
  const rows = orderRows(agents.map((sub) => agentFamilyRow(state, ws, sub)));
  return { rows, running: rows.filter((r) => isThreadWorking(r.state)).length, stoppable: [] };
}

/** A child chat's line at its top: the chat that started it. Undefined: it is no thread, or threads are off. */
export function startedBy(state: ThreadFamilySource, channel: string): ThreadFamilyParent | undefined {
  if (!state.prefs.agentThreads || !channel.startsWith(WS)) return undefined;
  const all = state.projects.flatMap((p) => p.workspaces);
  const ws = all.find((w) => w.id === channel.slice(WS.length));
  return ws?.thread ? threadParent(state, ws, new Map(all.filter((w) => !w.archived).map((w) => [w.id, w]))) : undefined;
}

/**
 * Who sent a message to a child, for its label: the parent's title. Only the thread tools send an
 * agent's line with a request behind it; a child's own agent speaking in the chat has none.
 */
export function threadSender(state: ThreadFamilySource, item: { readonly channel?: string; readonly byAgent: boolean; readonly request?: string }): string | undefined {
  if (!item.byAgent || !item.request || !item.channel) return undefined;
  return startedBy(state, item.channel)?.title;
}

/** The threads a chat started, for its one compact line each, in start order. */
export function threadStarts(state: Pick<ThreadFamilySource, 'prefs' | 'self' | 'projects'>, channel: string): ThreadStart[] {
  if (!state.prefs.agentThreads) return [];
  return state.projects
    .flatMap((p) => p.workspaces)
    .filter((w) => w.thread?.parent === channel)
    .map((w) => {
      const harness = w.agent ?? defaultAgentOf(state.self);
      return { id: w.id, title: w.name, ts: w.thread!.startedAt, mark: agentMark(harness), agent: agentName(harness), ...(w.archived ? { archived: true as const } : {}) };
    })
    .sort((a, b) => a.ts - b.ts);
}

/** What a chat started, for the strip above its box, and whether its own agent works now. */
export interface StartedHere {
  readonly rows: readonly ThreadFamilyRow[];
  /** The chat's own agent works: it isn't waiting on them. */
  readonly busy: boolean;
}

/**
 * What a chat (any channel: a worktree, a chat in Chats, the room, a Your Mac chat) started: all its
 * child threads until they are archived, settled or not and wherever they run, so there is always a
 * way to them from the chat, also while its own agent works. With them, the worktrees it started with
 * task_start whose run works or waits for you (their end wakes its agent). A worktree that only posts
 * a note back here (askedFrom: start_worktree, work asked in a chat) never shows: the agent ended its
 * turn without listening. Needs you first, then working by start, then finished with the newest first.
 */
export function startedHere(state: ThreadFamilySource, channel: string): StartedHere {
  const busy = activityOf(state.log, channel).running;
  const live = state.projects.flatMap((p) => p.workspaces).filter((w) => !w.archived);
  if (channel.startsWith(WS) && !live.some((w) => `${WS}${w.id}` === channel)) return { rows: [], busy };
  const threads = state.prefs.agentThreads
    ? [...live.filter((w) => w.thread?.parent === channel).map((w) => threadFamilyRow(state, w)), ...(state.awayThreads ?? []).filter((t) => t.parent === channel).map((t) => awayFamilyRow(state, t))]
    : [];
  const started = live.filter((w) => !w.thread && `${WS}${w.id}` !== channel && w.startedInChat === channel);
  const worktrees = started.flatMap((w) => {
    const row = startedWorktreeRow(state, w);
    return row ? [row] : [];
  });
  const rows = orderRows([...threads, ...worktrees]);
  const finished = rows.filter((r) => !isThreadWorking(r.state)).sort((a, b) => (b.endedAt ?? b.since) - (a.endedAt ?? a.since));
  return { rows: [...rows.filter((r) => isThreadWorking(r.state)), ...finished], busy };
}

/** A worktree a chat started, while its run works or waits for you. Undefined: it is idle. */
export function startedWorktreeRow(state: ThreadFamilySource, w: Workspace): ThreadFamilyRow | undefined {
  const channel = `${WS}${w.id}`;
  const activity = activityOf(state.log, channel);
  const asks = activity.awaiting || state.approvals.some((a) => a.channel === channel) || state.questions.some((q) => q.channel === channel);
  if (!activity.running && !asks) return undefined;
  const harness = w.agent ?? defaultAgentOf(state.self);
  const model = w.model ?? harness.model;
  const key = issueForWorkspace(state.board, w.id)?.key;
  return {
    kind: 'worktree',
    id: w.id,
    title: key ?? w.name,
    state: asks ? 'needs_you' : 'running',
    mark: agentMark(harness),
    runtime: harness.runtime,
    agent: agentName(harness),
    ...(model ? { model } : {}),
    since: activity.startedAt ?? 0,
  };
}

/**
 * The strip's words: "Waiting on 2 threads" while the chat's agent is idle, "2 threads working" while
 * it works too, "3 threads" once all are settled; and how many need you.
 */
export function startedWords({ rows, busy }: StartedHere): { lead: string; needs: number; working: boolean } {
  const open = rows.filter((r) => isThreadWorking(r.state));
  const working = open.length > 0;
  const said = working ? open : rows;
  const threads = said.filter((r) => r.kind !== 'worktree').length;
  const worktrees = said.length - threads;
  const waiting = working && !busy;
  const count = (n: number, one: string): string => (n === 1 ? `${waiting ? 'a' : '1'} ${one}` : `${n} ${one}s`);
  const parts = [threads ? count(threads, 'thread') : '', worktrees ? count(worktrees, 'worktree') : ''].filter(Boolean).join(' and ');
  return { lead: waiting ? `Waiting on ${parts}` : working ? `${parts} working` : parts, needs: rows.filter((r) => r.state === 'needs_you').length, working };
}

/** Needs you, then working, then finished: each in creation order, so a settled row stays where it is among its batch. */
export function orderRows(rows: readonly ThreadFamilyRow[]): ThreadFamilyRow[] {
  return [...rows].sort((a, b) => threadRank(a.state) - threadRank(b.state) || a.since - b.since);
}

/** The rows in view: all that work, and the newest few that finished. Older finished rows fold into Earlier. */
export function panelRows(rows: readonly ThreadFamilyRow[], keepFinished: number, showAll: boolean): { shown: readonly ThreadFamilyRow[]; earlier: number } {
  if (showAll) return { shown: rows, earlier: 0 };
  const finished = rows.filter((r) => !isThreadWorking(r.state));
  const hide = new Set(finished.slice(0, Math.max(0, finished.length - keepFinished)));
  return { shown: rows.filter((r) => !hide.has(r)), earlier: hide.size };
}

/** A row's last word: its timer while it works, else what it is now. */
export function rowEnd(row: ThreadFamilyRow, now: number): string {
  if (row.state === 'waiting_limit' && row.resumesAt !== undefined) return `Waiting · ${resetWords(row.resumesAt, now)}`;
  return row.state === 'running' ? span(now - row.since) : THREAD_WORDS[row.state];
}

/** The harness a row's mark shows, with threads on: the chat's own agent, else yours. A main folder has no mark. */
export function harnessOf(state: Pick<AppState, 'prefs' | 'self' | 'projects'>, ws: Pick<Workspace, 'agent' | 'kind'>): AgentRef | undefined {
  if (!state.prefs.agentThreads || ws.kind === 'main' || !mixedHarnesses(state)) return undefined;
  return ws.agent ?? defaultAgentOf(state.self);
}

/** A child thread's row: a thread under it that works or needs you counts as its own state, as the row is the way there. */
export function threadFamilyRow(state: ThreadFamilySource, w: Workspace): ThreadFamilyRow {
  const harness = w.agent ?? defaultAgentOf(state.self);
  const thread = w.thread!;
  const stateNow = threadStateWithin(state, w) ?? 'queued';
  const model = w.model ?? harness.model;
  const endedAt = !isThreadWorking(stateNow) ? thread.outcome?.at : undefined;
  return {
    kind: 'thread',
    id: w.id,
    title: w.name,
    state: stateNow,
    mark: agentMark(harness),
    runtime: harness.runtime,
    agent: agentName(harness),
    ...(model ? { model } : {}),
    since: isThreadWorking(stateNow) ? (activityOf(state.log, `${WS}${w.id}`).startedAt ?? thread.startedAt) : thread.startedAt,
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(stateNow === 'waiting_limit' && thread.limit ? { resumesAt: thread.limit.at } : {}),
  };
}

/** A thread on another place (BLG-1683): its record here, its place in the title's line. */
export function awayFamilyRow(state: Pick<ThreadFamilySource, 'self'>, t: AwayThread): ThreadFamilyRow {
  const harness = defaultAgentOf(state.self);
  return {
    kind: 'thread',
    id: t.id,
    title: `${t.title} · ${t.placeName}`,
    state: t.state,
    mark: agentMark(harness),
    runtime: harness.runtime,
    agent: t.agent ?? agentName(harness),
    ...(t.model ? { model: t.model } : {}),
    since: t.startedAt,
    ...(t.state !== 'running' && t.outcome ? { endedAt: t.outcome.at } : {}),
    away: { place: t.place, placeName: t.placeName, worktree: t.worktree },
  };
}

/** A native sub-agent's row: its parent chat's harness, and its own model when known. */
export function agentFamilyRow(state: Pick<ThreadFamilySource, 'self'>, ws: Pick<Workspace, 'agent'>, sub: SubAgent): ThreadFamilyRow {
  const harness = ws.agent ?? defaultAgentOf(state.self);
  const a = sub.agent;
  return {
    kind: 'agent',
    id: a.id,
    title: agentTitle(a),
    state: a.status === 'running' ? 'running' : a.status === 'failed' ? 'failed' : a.status === 'finished' || a.status === 'idle' ? 'done' : 'stopped',
    mark: agentMark(harness),
    runtime: harness.runtime,
    agent: agentName(harness),
    ...(a.model ? { model: a.model } : {}),
    since: a.startedAt,
    ...(a.status !== 'running' ? { endedAt: a.endedAt ?? a.lastAt } : {}),
  };
}
