import type { AppState } from '../../../../src/core/store.js';
import { isPlanOwned } from '../../../../src/core/plans/owner.js';
import { isSentinelWork, sentinelWork } from '../../../../src/core/sentinel/whose.js';
import { parentIdOf, rowHolders } from '../../../../src/core/threads/holder.js';
import { laterUntil } from '../../../../src/core/triage/facts.js';
import type { Workspace } from '../../../../src/workspaces/types.js';
import { onlyProjectOf } from '../../../../src/ui/workspace-models.js';
import { isAgentWorktree } from '../claude-code/subagents-model.js';

/**
 * Which worktrees the sidebar draws under a chat's row, with Agent threads on or off: the ones it
 * started as tasks and (threads off) its threads, each a conversation of its own. One the chat works
 * in, or that its agent made by hand, has no conversation: it is part of the chat (`inside`) and is
 * drawn nowhere; the chat's row, header and Info panel show it. With threads on, its threads are drawn there by the Threads panel's rule (threads-model.ts).
 * Only where a row is drawn: whose record, unread and category speak for it stays core/threads/holder.ts.
 * Pure (tests/mac-nesting.test.ts).
 */

export type NestSource = Pick<AppState, 'projects' | 'shared' | 'plans' | 'board' | 'sentinel' | 'prefs'> & { readonly triage?: AppState['triage'] };

export interface Nesting {
  /** A worktree with no conversation of its own → the chat it is part of. No row anywhere. */
  readonly inside: ReadonlyMap<string, string>;
  /** A worktree → the chat its row is under. One that is not here has its row where it always was. */
  readonly under: ReadonlyMap<string, string>;
  readonly children: ReadonlyMap<string, readonly Workspace[]>;
  /** The project whose list a nested row ends up in: that of the chat at the top. */
  readonly home: ReadonlyMap<string, string>;
  /** A chat of no project that works in exactly one → that project, which lists it too. Its row in Chats or its category stays. */
  readonly alsoIn: ReadonlyMap<string, string>;
  /** A sentinel had these made (by channel): they are on its page, in no list of yours. */
  readonly sentinels: { has(channel: string): boolean };
}

interface Known {
  readonly of: readonly unknown[];
  readonly nesting: Nesting;
}

const WS = 'ws:';

/** Once per projects list and what else it reads: every row asks. */
const known = new WeakMap<object, Known>();

export function nestingOf(state: NestSource): Nesting {
  const of = [state.plans, state.board, state.sentinel, state.prefs, state.triage, state.shared];
  const was = known.get(state.projects);
  if (was?.of.every((x, i) => x === of[i])) return was.nesting;
  const nesting = work(state);
  known.set(state.projects, { of, nesting });
  return nesting;
}

/**
 * The same for another place's list of this state (a computer's or factory's rows in your sidebar):
 * that place's own categories don't flatten it there.
 */
export const nestingElsewhere = (state: NestSource): Nesting => (state.prefs.chatCategories ? work({ ...state, prefs: { ...state.prefs, chatCategories: false } }) : nestingOf(state));

/** Whether a worktree or chat has a row of its own in its project's list: it is no sentinel's, part of no chat and under none, or a filter hides the chat it is under. */
export function hasOwnRow(nesting: Nesting, id: string, shows: (channel: string) => boolean = () => true): boolean {
  if (nesting.inside.has(id) || nesting.sentinels.has(`${WS}${id}`)) return false;
  const chat = nesting.under.get(id);
  return chat === undefined || !shows(`${WS}${chat}`);
}

/** The chats of no project that this project lists too. */
export const guestsOf = (state: NestSource, projectId: string): readonly Workspace[] => {
  const { alsoIn } = nestingOf(state);
  return alsoIn.size ? state.projects.flatMap((p) => p.workspaces.filter((w) => alsoIn.get(w.id) === projectId)) : [];
};

/** The rows under a chat that a filter leaves: one with no conversation of its own always goes with its chat. */
export const shownUnder = (nested: readonly Workspace[], holders: ReadonlyMap<string, string>, shows: (channel: string) => boolean): readonly Workspace[] =>
  nested.filter((w) => holders.has(w.id) || shows(`${WS}${w.id}`));

/** The worktrees that are part of a chat. */
export const insideOf = (nesting: Nesting, id: string): readonly string[] => [...nesting.inside].flatMap(([w, chat]) => (chat === id ? [w] : []));

/** The worktrees under a row, at any depth. */
export const allUnder = (nesting: Nesting, id: string): readonly Workspace[] => (nesting.children.get(id) ?? []).flatMap((w) => [w, ...allUnder(nesting, w.id)]);

function work(state: NestSource): Nesting {
  const all = state.projects.flatMap((p) => p.workspaces);
  const byId = new Map(all.map((w) => [w.id, w]));
  const holders = rowHolders(state);
  const threads = state.prefs.agentThreads === true;
  const homes = new Set(state.plans.plans.map((p) => p.home));
  // With the categories on, the chats of no project are in flat lists: nothing can sit under them.
  const flat = new Set(state.prefs.chatCategories ? state.projects.filter((p) => !p.root).map((p) => p.id) : []);
  const ofOther = (w: Workspace): boolean => isPlanOwned(state, w.id) || homes.has(`${WS}${w.id}`) || isSentinelWork(state, `${WS}${w.id}`) || isAgentWorktree(w);
  const later = (w: Workspace): boolean => laterUntil(state, `${WS}${w.id}`) !== undefined;
  /** Drawn by the Threads panel's rule, as a thread's line: nothing sits under that. */
  const isLine = (w: Workspace): boolean => threads && parentIdOf(w) !== undefined && holders.has(w.id);

  /** Part of its chat: `holders` has it only while a chat's row stands for it, so none is out of reach. */
  const isInside = (w: Workspace): boolean => holders.has(w.id) && !isLine(w) && (w.chat !== undefined || (w.external && w.inChat !== undefined));

  const chatOf = (w: Workspace): Workspace | undefined => {
    if (isInside(w) || w.archived || w.kind === 'main' || isLine(w) || ofOther(w)) return undefined;
    const held = holders.has(w.id);
    const started = w.startedInChat?.startsWith(WS) ? w.startedInChat.slice(WS.length) : undefined;
    const id = held ? (w.chat ?? w.inChat) : ((threads ? undefined : parentIdOf(w)) ?? (w.thread ? undefined : started));
    let chat = id === undefined ? undefined : byId.get(id);
    // Its chat is itself a thread's line, or a worktree that is part of a chat: the chat that one goes with.
    for (const seen = new Set<string>(); chat && (isLine(chat) || isInside(chat)) && !seen.has(chat.id); ) {
      seen.add(chat.id);
      chat = byId.get((isLine(chat) ? parentIdOf(chat) : (chat.chat ?? chat.inChat))!);
    }
    if (!chat || chat.id === w.id || chat.archived || chat.kind === 'main' || isLine(chat) || ofOther(chat) || flat.has(chat.projectId)) return undefined;
    // Put off till later, one of them alone: each keeps its place, so neither hides the other.
    return !held && (later(w) || later(chat)) ? undefined : chat;
  };

  const direct = new Map(all.flatMap((w) => {
    const chat = chatOf(w);
    return chat ? [[w.id, chat] as const] : [];
  }));
  /** The row at the top. None when a row on the way is not drawn, or a damaged file makes a circle. */
  const topOf = (id: string): Workspace | undefined => {
    const seen = new Set([id]);
    let at = direct.get(id);
    while (at) {
      if (seen.has(at.id)) return undefined;
      seen.add(at.id);
      const up = direct.get(at.id);
      if (!up) return holders.has(at.id) ? undefined : at;
      at = up;
    }
    return undefined;
  };

  const under = new Map<string, string>();
  const children = new Map<string, Workspace[]>();
  const home = new Map<string, string>();
  for (const [id, chat] of direct) {
    const top = topOf(id);
    if (!top) continue;
    under.set(id, chat.id);
    home.set(id, top.projectId);
    children.set(chat.id, [...(children.get(chat.id) ?? []), byId.get(id)!]);
  }
  const inside = new Map(all.flatMap((w) => (isInside(w) ? [[w.id, (w.chat ?? w.inChat)!] as const] : [])));
  const alsoIn = new Map(all.flatMap((w) => {
    const project = w.kind !== 'chat' || holders.has(w.id) || under.has(w.id) || isPlanOwned(state, w.id) || homes.has(`${WS}${w.id}`) || isSentinelWork(state, `${WS}${w.id}`) ? undefined : onlyProjectOf(state.projects, w);
    return project === undefined ? [] : [[w.id, project] as const];
  }));
  return { inside, under, children, home, alsoIn, sentinels: sentinelWork(state) };
}
