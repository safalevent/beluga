import { askedByOf } from '../../shared/asked-by.js';
import type { SentinelMark } from '../../shared/sentinel-mark.js';
import type { Workspace } from '../../workspaces/types.js';
import type { DomainState } from '../store.js';
import { sentinelOfBotChannel } from './bot.js';
import { isSentinelChat, sentinelChannels } from './model.js';

/**
 * The conversations a sentinel had made, by channel: its runs' chats and worktrees, and the threads
 * and worktrees that come from those or from its own chat. They are the sentinel's, not yours: the
 * sidebar, the categories, the counts and the phone's lists leave them out. The work's own record
 * says so, so it holds when the sentinel moved to another computer, was deleted, or forgot the run.
 *
 * A chat of yours that a sentinel only wrote in stays yours, and so does what is made for it. So
 * does a fork: you made it to go on yourself. (Whose doing a turn is, is run-behind.ts.)
 * Pure and browser-safe.
 */
type WhoseSource = Pick<DomainState, 'projects' | 'sentinel'>;

const WS = 'ws:';
const known = new WeakMap<object, { readonly sentinel: unknown; readonly made: ReadonlyMap<string, SentinelMark> }>();

export function sentinelWork(state: WhoseSource): ReadonlyMap<string, SentinelMark> {
  const hit = known.get(state.projects);
  if (hit?.sentinel === state.sentinel) return hit.made;
  const made = work(state);
  known.set(state.projects, { sentinel: state.sentinel, made });
  return made;
}

function work(state: WhoseSource): ReadonlyMap<string, SentinelMark> {
  const byId = new Map(state.projects.flatMap((p) => p.workspaces).map((w) => [w.id, w]));
  const made = new Map<string, SentinelMark>([...sentinelChannels(state.sentinel)].map(([channel, o]) => [channel, { id: o.sentinel.id, ...(o.runId ? { runId: o.runId } : {}) }]));
  const own = (w: Workspace): SentinelMark | undefined => {
    if (w.forkedFrom) return undefined;
    if (w.sentinel && !w.sentinel.wroteIn) return w.sentinel;
    // On a factory, from before the marks: who asked for it was one of its sentinels.
    return askedByOf(w.askedBy)?.sentinel ? {} : undefined;
  };
  const whose = (w: Workspace, seen: ReadonlySet<string>): SentinelMark | undefined => {
    const said = made.get(`${WS}${w.id}`);
    if (said || seen.has(w.id)) return said;
    // What works for a chat is whoever's that chat is.
    const from = (w.thread?.parentGone ? undefined : w.thread?.parent) ?? (w.chat ? `${WS}${w.chat}` : undefined);
    if (from === undefined) return own(w);
    if (isSentinelChat(from)) {
      const s = sentinelOfBotChannel(state.sentinel.items, from);
      return s ? { id: s.id } : {};
    }
    const chat = from.startsWith(WS) ? byId.get(from.slice(WS.length)) : undefined;
    if (chat) return whose(chat, new Set([...seen, w.id]));
    return from.startsWith(WS) ? own(w) : undefined;
  };
  for (const w of byId.values()) {
    const mark = w.kind === 'main' ? undefined : whose(w, new Set());
    if (mark) made.set(`${WS}${w.id}`, mark);
  }
  return made;
}

/** Whether a sentinel had this conversation made. */
export const isSentinelWork = (state: WhoseSource, channel: string | undefined): boolean => channel !== undefined && sentinelWork(state).has(channel);

/** Whether an agent at work in `here` is a sentinel's own (its chat, or work it set going): it finds what its runs did. */
export const isSentinelsAgent = (state: WhoseSource, here: string | undefined): boolean => here !== undefined && (isSentinelChat(here) || isSentinelWork(state, here));

/**
 * A sentinel's own working chat: the prompt its step got, what its agent did and said. Nothing of
 * yours finds or offers it (search, "@", the palette, your agent's lists); its run's page shows it.
 * A worktree it opened is work you may want to go to, so that one can still be found.
 */
export function isSentinelInside(state: WhoseSource, channel: string): boolean {
  if (!isSentinelWork(state, channel)) return false;
  const id = channel.startsWith(WS) ? channel.slice(WS.length) : undefined;
  return !state.projects.some((p) => p.workspaces.some((w) => w.id === id && w.kind === 'worktree'));
}

const yours = new WeakMap<object, { readonly sentinel: unknown; readonly projects: WhoseSource['projects'] }>();

/**
 * Your projects without the sentinels' own working chats (isSentinelInside): what a list to pick or
 * find from reads. The same object while it leaves out the same chats, so a sentinel at work redraws nothing.
 */
export function projectsToFind(state: WhoseSource): WhoseSource['projects'] {
  const hit = yours.get(state.projects);
  if (hit?.sentinel === state.sentinel) return hit.projects;
  const made = sentinelWork(state);
  const inside = (w: Workspace): boolean => w.kind !== 'worktree' && made.has(`${WS}${w.id}`);
  const next = state.projects.map((p) => (p.workspaces.some(inside) ? { ...p, workspaces: p.workspaces.filter((w) => !inside(w)) } : p));
  const same = (a: WhoseSource['projects']): boolean => a.every((p, i) => p.workspaces.length === next[i]!.workspaces.length && p.workspaces.every((w, j) => w === next[i]!.workspaces[j]));
  const projects = [hit?.projects, state.projects].find((a) => a !== undefined && same(a)) ?? next;
  yours.set(state.projects, { sentinel: state.sentinel, projects });
  return projects;
}
