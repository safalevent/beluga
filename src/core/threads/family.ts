import { type DomainState, type LogItem, busyChannels } from '../store.js';
import type { Workspace } from '../../workspaces/types.js';
import { parentIdOf } from './holder.js';

/**
 * What goes with a chat when it is archived, restored or deleted: its threads at any depth, the
 * worktrees it works in, and the worktrees in its own folder. The workspace controller applies it, so every way to archive a chat
 * keeps to it, and the dialogs count with it. Pure and browser-safe.
 */

const WS = 'ws:';

/** The chat a workspace goes with: a thread's, that of a worktree it works in, or of one in its folder that has a conversation. */
export const ownerIdOf = (w: Workspace): string | undefined => parentIdOf(w) ?? w.chat ?? (w.external ? undefined : w.inChat);

/**
 * The workspaces that go with a chat, each after its own (the order they go in; a restore reads it
 * backwards). A thread that a person kept on its own (`parentGone`) and the threads under it stay.
 */
export function familyIds(all: readonly Workspace[], id: string): string[] {
  const under = new Map<string, string[]>();
  for (const w of all) {
    const chat = ownerIdOf(w);
    if (chat !== undefined) under.set(chat, [...(under.get(chat) ?? []), w.id]);
  }
  const out: string[] = [];
  const seen = new Set([id]);
  const walk = (at: string): void => {
    for (const child of under.get(at) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      walk(child);
      out.push(child);
    }
  };
  walk(id);
  return out;
}

/**
 * What a restore of `id` brings back: those archived with it, or with the same chat as it and under
 * it. Parents first, so no row shows alone on the way. By `archivedWith`, so also what is no longer
 * under it (the Agent threads setting changed since).
 */
export function restoreIds(all: readonly Workspace[], id: string): string[] {
  const byId = new Map(all.map((w) => [w.id, w]));
  const top = byId.get(id)?.archivedWith;
  const under = familyIds(all, id).reverse();
  const back = (x: string, by: string | undefined): boolean => by !== undefined && Boolean(byId.get(x)?.archived) && byId.get(x)!.archivedWith === by;
  return [...under.filter((x) => back(x, id) || back(x, top)), ...all.filter((w) => w.id !== id && !under.includes(w.id) && back(w.id, id)).map((w) => w.id)];
}

export interface ProjectFamily {
  /** Its chats and worktrees to archive as a chat is, with what goes with each: those with threads or with worktrees in other projects, and the threads of chats elsewhere. None is under another. */
  readonly tops: readonly string[];
  /** The threads and worktrees that go with them from other projects. */
  readonly away: readonly string[];
  /** The threads in the project that chats elsewhere started. Those chats stay. */
  readonly guests: readonly string[];
}

/**
 * What goes with a project when it is deleted from Beluga. A main folder cannot be archived, and a
 * restore brings threads back only with their chat, so the threads of a main folder elsewhere stay:
 * they have rows of their own (holder.ts).
 */
export function projectFamily(all: readonly Workspace[], projectId: string): ProjectFamily {
  const byId = new Map(all.map((w) => [w.id, w]));
  const live = (ids: readonly string[]): string[] => ids.filter((id) => !byId.get(id)!.archived);
  const here = all.filter((w) => w.projectId === projectId && !w.archived && w.kind !== 'main' && !w.external);
  const under = new Map(here.map((w) => [w.id, live(familyIds(all, w.id))]));
  const covered = new Set([...under.values()].flat());
  // Its own worktrees in this project go with the project, as any worktree here: they alone don't put the chat away.
  const moreThanOwn = (id: string): boolean => under.get(id)!.some((x) => byId.get(x)!.chat !== id || byId.get(x)!.projectId !== projectId);
  const tops = here.filter((w) => !covered.has(w.id) && (parentIdOf(w) !== undefined || moreThanOwn(w.id))).map((w) => w.id);
  const elsewhere = (id: string | undefined): boolean => id !== undefined && byId.has(id) && byId.get(id)!.projectId !== projectId;
  return {
    tops,
    away: [...new Set(tops.flatMap((id) => under.get(id)!))].filter(elsewhere),
    guests: here.filter((w) => elsewhere(parentIdOf(w))).map((w) => w.id),
  };
}

/** What works, waits or needs you under a chat: a person is asked before it stops. */
export function familyAtWork(state: HoldSource, id: string): readonly Workspace[] {
  const busy = busyChannels(state.log);
  return membersOf(state, id).filter((w) => holds(state, w, busy));
}

/** The worktrees in a chat's folder that nobody talked in: git is all they have, so they are removed (branch kept), not archived. */
export const handmadeIn = (all: readonly Workspace[], id: string): Workspace[] => all.filter((w) => w.external && !w.archived && w.inChat === id);

/**
 * A screen from before threads followed their chat asks what to do with them, and can answer "keep".
 * Nobody loses a thread they chose to keep: the call is refused, with the reason.
 */
export function refuseKeeping(children: 'with' | 'keep' | undefined): void {
  if (children === 'keep') throw new Error('A chat’s threads now go with it, so they cannot be kept. Beluga did nothing. Update Beluga on this device to see what goes.');
}

type HoldSource = Pick<DomainState, 'projects' | 'log' | 'approvals' | 'questions' | 'unread' | 'claudeCode'>;

/** Something under this chat works, waits its turn or needs you: Beluga never archives the chat by itself then. */
export function familyHolds(state: HoldSource, id: string): boolean {
  const busy = busyChannels(state.log);
  return membersOf(state, id).some((w) => holds(state, w, busy));
}

/** What an archive of this chat would take along. */
function membersOf(state: Pick<DomainState, 'projects'>, id: string): Workspace[] {
  const all = state.projects.flatMap((p) => p.workspaces);
  const byId = new Map(all.map((w) => [w.id, w]));
  return [...familyIds(all, id).map((x) => byId.get(x)!), ...[id, ...familyIds(all, id)].flatMap((x) => handmadeIn(all, x))].filter((w) => !w.archived);
}

/**
 * The news in a thread that its chat's row must tell you: its run failed and you have not seen it, or
 * a person wrote there. That it finished is the parent agent's news, not yours.
 */
export function heldNews(state: Pick<DomainState, 'log' | 'unread'>, w: Workspace): 'failed' | 'message' | undefined {
  const channel = `${WS}${w.id}`;
  if (!state.unread[channel]) return undefined;
  const last = lastIn(state.log, channel);
  if (last?.type === 'agent') return (w.thread ? w.thread.outcome?.state === 'failed' : last.status === 'error') ? 'failed' : undefined;
  return last?.type === 'chat' && !last.byAgent ? 'message' : undefined;
}

function holds(state: HoldSource, w: Workspace, busy: ReadonlySet<string>): boolean {
  const channel = `${WS}${w.id}`;
  return (
    busy.has(channel) ||
    Boolean(w.thread?.owed.length || w.thread?.limit) ||
    state.approvals.some((a) => a.channel === channel) ||
    state.questions.some((q) => q.channel === channel) ||
    state.claudeCode.sessions.some((x) => x.workspaceId === w.id && x.status === 'working') ||
    heldNews(state, w) !== undefined
  );
}

function lastIn(log: readonly LogItem[], channel: string): LogItem | undefined {
  for (let i = log.length - 1; i >= 0; i--) if (log[i]!.channel === channel) return log[i];
  return undefined;
}
