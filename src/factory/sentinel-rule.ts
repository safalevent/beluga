import { sentinelOfBotChannel } from '../core/sentinel/bot.js';
import type { Sentinel } from '../core/sentinel/model.js';
import { type AskedBy, askedByOf } from '../shared/asked-by.js';
import type { Access } from '../shared/factory.js';

/**
 * Whose a sentinel on a factory is, and what the others may do with it (docs/factory.md, Sentinels).
 * It runs on its owner's sign-in there, so only its owner changes it, runs it or reads what it ran:
 * a teammate who could edit its prompt would use that sign-in. An admin may only stop it. Shared
 * (`claimed`), the team sees its reports and numbers through `sentinel.syncList`, never its insides.
 *
 * Unlocked (`open`), every member may change it and run it. It then runs as itself (`actorOf`), on the
 * factory's accounts: an identity no member has, so nothing it does can find a person's sign-in.
 * Pure: the daemon asks it for each member's call.
 */

/** A sentinel as the rule reads it: its owner's peer id ('' the factory's own). */
export interface OwnedSentinel {
  readonly id: string;
  readonly owner: string;
  readonly access: Access;
  /** The call names a run it made on its owner's accounts, before it was unlocked: that stays theirs. */
  readonly ownersRun?: boolean;
}

/** What unlocked means for a teammate: change it, run it, answer for it and read what it ran. Never delete it, move it away or unlock it further. */
export const TEAM_MAY: ReadonlySet<string> = new Set(['sentinel.update', 'sentinel.pause', 'sentinel.run', 'sentinel.stop', 'sentinel.test', 'sentinel.decide', 'sentinel.runGet', 'sentinel.ask', 'sentinel.duplicate', 'sentinel.webhookUrl', 'sentinel.webhookCopied', 'sentinel.webhookAddress', 'sentinel.rotateSecret']);

/** Calls that name no sentinel of someone's, or answer each member only with what they may see. */
const FOR_ALL: ReadonlySet<string> = new Set(['sentinel.create', 'sentinel.recipes', 'sentinel.forChat', 'sentinel.syncList', 'sentinel.syncRuns', 'sentinel.syncMetric', 'sentinel.coverSay', 'sentinel.coverTalk', 'sentinel.coverTake', 'sentinel.coverChunk', 'sentinel.moveReceive', 'sentinel.moveLand', 'sentinel.moveChunk']);
/** Calls whose first argument is a run's id; the rest name a sentinel. Never one for the other: a sentinel can be named like a run. */
export const NAMES_A_RUN: ReadonlySet<string> = new Set(['sentinel.stop', 'sentinel.runGet', 'sentinel.runDelete', 'sentinel.decide', 'sentinel.runFile', 'sentinel.runFileOpen']);
/** The factory's own settings and its one Sentinel chat. */
const FOR_ADMINS: ReadonlySet<string> = new Set(['sentinel.setRunAtOnce', 'sentinel.webhookAddressSet', 'sentinel.chatNew', 'sentinel.chatOpen', 'sentinel.chatClear', 'sentinel.chatDelete']);

export const SENTINEL_NOT_HERE = 'That whale isn’t on this factory.';
export const SENTINEL_BEFORE = 'That run was made on a member’s own accounts, before they gave the whale to the factory: it stays private.';
export const SENTINEL_NOT_YOURS = 'That is another member’s whale, and it is locked: only they change it or run it. An admin can pause or delete it.';

/** Why `peer` may not make this `sentinel.*` call; undefined: they may. `target`: the sentinel its first argument names (itself or one of its runs). */
export function sentinelRefuses(c: { readonly method: string; readonly args: readonly unknown[]; readonly peer: string; readonly admin: boolean }, target: OwnedSentinel | undefined): string | undefined {
  if (FOR_ALL.has(c.method)) return undefined;
  if (FOR_ADMINS.has(c.method)) return c.admin ? undefined : 'Only an admin of this factory can do that.';
  if (!target) return SENTINEL_NOT_HERE;
  if (target.owner === c.peer) return undefined;
  // Given to the factory: what it ran before, on a member's accounts, is no admin's to read.
  if (!target.owner && target.ownersRun) return SENTINEL_BEFORE;
  if (target.access === 'open' && !target.ownersRun && TEAM_MAY.has(c.method)) return undefined;
  if (c.admin && (!target.owner || c.method === 'sentinel.stop' || c.method === 'sentinel.remove' || (c.method === 'sentinel.pause' && c.args[1] === true))) return undefined;
  return target.access === 'private' && !c.admin ? SENTINEL_NOT_HERE : SENTINEL_NOT_YOURS;
}

/** The member a sentinel belongs to ('' none: this computer's own, or the factory's). */
export const memberOf = (s: Pick<Sentinel, 'askedBy'>): string => {
  const by = askedByOf(s.askedBy);
  return by?.kind === 'member' ? by.id : '';
};

/** Two sentinels of one person: only then may one start the other, or read what it found. */
export const sameOwner = (a: Pick<Sentinel, 'askedBy'>, b: Pick<Sentinel, 'askedBy'>): boolean => memberOf(a) === memberOf(b);

// ---- one on the factory's accounts (Sentinel.team)

type Actor = Pick<Sentinel, 'id' | 'askedBy' | 'team'>;
const TEAM = 'team:';

/** Whose sign-ins its runs use: its owner's; '' the factory's own. */
export const accountOf = (s: Pick<Sentinel, 'askedBy' | 'team'>): string => (s.team ? '' : memberOf(s));

/** Who its runs are to the factory: its owner; or, on the factory's accounts, the sentinel itself, which is no member. */
export const actorOf = (s: Actor): string => (s.team ? `${TEAM}${s.id}:${memberOf(s)}` : memberOf(s));

/** The asker its runs' chats and worktrees carry. */
export const askerFor = (s: Actor & Pick<Sentinel, 'name'>): AskedBy | undefined => (s.team ? { kind: 'member', id: actorOf(s), name: s.name.slice(0, 80), sentinel: true } : s.askedBy?.kind === 'member' ? { ...s.askedBy, sentinel: true } : undefined);

interface Made {
  readonly id: string;
  readonly askedBy?: unknown;
  readonly chat?: string;
  readonly thread?: { readonly parent: string };
  readonly forkedFrom?: string;
}

/**
 * The sentinel's asker behind a chat or worktree: its own, or that of the chat it works for, that
 * started it or that it was forked from (what is in it came from there, whoever's it says it is).
 */
export function sentinelBehind(projects: ReadonlyArray<{ readonly workspaces: readonly Made[] }>, channel: string, only: (by: AskedBy) => boolean = () => true): AskedBy | undefined {
  for (const { work } of behind(projects, channel)) {
    const by = askedByOf(work?.askedBy);
    if (by?.sentinel && only(by)) return by;
  }
  return undefined;
}

/** A chat, then all it works for, was started from or was forked from. `work`: none for a chat that isn't a project's (Your Mac's, a sentinel's own). */
function* behind(projects: ReadonlyArray<{ readonly workspaces: readonly Made[] }>, channel: string): Generator<{ readonly id: string; readonly work?: Made }> {
  const all = new Map(projects.flatMap((p) => p.workspaces).map((w) => [w.id, w]));
  const seen = new Set<string>();
  const queue = [channel.replace(/^ws:/, '')];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const work = all.get(id);
    yield { id, ...(work ? { work } : {}) };
    for (const from of [work?.chat, work?.thread?.parent.replace(/^ws:/, ''), work?.forkedFrom]) if (from) queue.push(from);
  }
}

/** An unlocked sentinel's chat, or one that came from it: anyone may have written what the agent reads there. */
export const teamBehind = (projects: ReadonlyArray<{ readonly workspaces: readonly Made[] }>, channel: string): AskedBy | undefined => sentinelBehind(projects, channel, (by) => teamOf(by.id) !== undefined);

/** The same, and also an unlocked sentinel's own chat with its team, or work that was started from there. */
export function openChatBehind(state: { readonly projects: ReadonlyArray<{ readonly workspaces: readonly Made[] }>; readonly sentinel: { readonly items: readonly Sentinel[] } }, channel: string): boolean {
  if (teamBehind(state.projects, channel)) return true;
  for (const { id, work } of behind(state.projects, channel)) if (!work && sentinelOfBotChannel(state.sentinel.items, id)?.team) return true;
  return false;
}

/** The sentinel (and its owner then) an asker is, when it's one on the factory's accounts. */
export function teamOf(askerId: string | undefined): { readonly sentinel: string; readonly owner: string } | undefined {
  if (!askerId?.startsWith(TEAM)) return undefined;
  const [, sentinel = '', owner = ''] = askerId.split(':');
  return { sentinel, owner };
}
