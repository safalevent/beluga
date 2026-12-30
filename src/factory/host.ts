import type { Sorting } from '../shared/sorting.js';
import type { Socket } from 'node:net';
import type { Method } from '../ipc/api.js';
import type { AgentRef } from '../protocol.js';
import type { ReadyModel } from '../core/sentinel/fallback.js';
import type { ModelChoice } from '../core/sentinel/model.js';
import { FACTORY_NOT_READY, type FactoryView, type ItemPick, type OwnedLike, type Runner, RunsWith } from '../shared/factory.js';

/**
 * What answers the `factory.*` methods on this daemon (BLG-1521). Until factories are built, no host
 * is attached: `factory.list` says none (so the app shows nothing new) and every other method answers
 * that factories aren't ready. The demo attaches its own host (machines/demo-scene.ts).
 */

export type FactoryMethod = Extract<Method, `factory.${string}`>;

export interface FactoryHost {
  readonly list: () => readonly FactoryView[];
  /** Any other factory method, with its checked arguments. */
  readonly call: (method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]) => unknown;
  /** Every `factory.update` step is its own (the demo's): no build files read or sent from this computer (BLG-1651). */
  readonly ownsUpdate?: boolean;
}

const hosts = new WeakMap<object, FactoryHost>();

/**
 * More of the factory here, beside its host (BLG-1564: Runs With, factory/runs-here.ts): methods it
 * answers itself, and what it adds to this factory's own view (the first the host lists).
 */
export interface FactoryExtension {
  readonly handles: (method: string) => boolean;
  readonly call: (method: string, args: readonly unknown[]) => unknown;
  readonly view: (view: FactoryView) => FactoryView;
  /** A member left or was removed (BLG-1542): what they had here goes. */
  readonly memberRemoved?: (peerId: string) => Promise<void>;
  /** Keep what new work runs with (BLG-1572): a workspace id, or `sentinel:<id>`. */
  readonly keepRunsWith?: (key: string, runsWith: RunsWith) => void;
  /** Whose a conversation is ('' the factory's own; undefined: not a factory item: BLG-1571). */
  readonly ownerOf?: (channel: string) => string | undefined;
  /** Whose turn it is in a conversation, or was last: what it runs with is theirs (BLG-1766). */
  readonly turnOf?: (channel: string) => string | undefined;
  /** What a member's messages in a conversation run with. */
  readonly pickOf?: (channel: string, member: string) => ItemPick;
  /** A member changed their own model, agent or effort in a chat: true when it is kept for their next turn, as another's turn holds the chat's now. */
  readonly pickFor?: (channel: string, change: PickChange) => boolean;
  /** The factory's own runners (its subscriptions, keys, local models). */
  readonly runnerList?: () => readonly Runner[];
  /** What an item runs with from its next run. */
  readonly setRunsWith?: (workspaceId: string, runsWith: RunsWith | undefined) => void;
  /** A sentinel's model for a member's run here, looked at now (core/sentinel/fallback.ts): what it runs with, or why it can't. */
  readonly sentinelModel?: (owner: string, sentinelId: string, choice: ModelChoice, payer?: string) => Promise<ReadyModel>;
  /** The agents a member is signed in to here themselves (never the factory's own), those known to be signed out left out. */
  readonly memberAgents?: (peer: string) => readonly string[];
  /** How much of a member's own five-hour window with an agent is used here, in percent (undefined: not known). */
  readonly memberPlan?: (peer: string, agent: string) => number | undefined;
  /** One answer with no tools on a member's own sign-in with an agent, never on the factory's or another member's. Throws when they have none. */
  readonly answerAs?: (peer: string, ask: { readonly system: string; readonly prompt: string; readonly signal: AbortSignal }) => Promise<string>;
  /** A member's own GitHub token here (never the factory's), for gh. */
  readonly ownGitHub?: (peer: string) => string | undefined;
  /** What was picked for new work, by its key (`sentinel:<id>`). */
  readonly pickedFor?: (key: string) => RunsWith | undefined;
  /** A member's git name and GitHub token here, for a command run as them ('' the factory's own). */
  readonly gitEnvOf?: (owner: string) => Readonly<Record<string, string>>;
  /** A member's tunnel to a runner port: through the key-adding proxy when it needs a key (BLG-1643). */
  readonly memberModelConnect?: (port: number) => Socket;
}

/** One change of a member's own pick, as the composer makes it. */
export type PickChange = { readonly model: string } | { readonly effort: string } | { readonly agent: AgentRef | undefined };

/** On a factory: the asking member's pick kept for their own next turn (see FactoryExtension.pickFor). False: the caller changes the chat's own. */
export const keptOwnPick = (session: object, channel: string | undefined, change: PickChange): boolean => {
  const kept = channel !== undefined && extensionOf(session)?.pickFor?.(channel, change) === true;
  if (kept) factoryChanged(session);
  return kept;
};

const parts = new WeakMap<object, ReadonlyMap<string, FactoryExtension>>();

/** This daemon's factory extension (its parts as one), when it is a factory. */
export const factoryExtensionOf = (session: object): FactoryExtension | undefined => extensionOf(session);

/** Attach (or take off, with undefined) one part of the factory here; `key` names the part (Runs With is `runs`, Slack is `slack`). */
export function attachFactoryExtension(session: object, ext: FactoryExtension | undefined, key = 'runs'): void {
  const next = new Map(parts.get(session) ?? []);
  if (ext) next.set(key, ext);
  else next.delete(key);
  parts.set(session, next);
}

/** The parts as one: the first that handles a method answers it, and each adds to the view in turn. */
function extensionOf(session: object): FactoryExtension | undefined {
  const all = [...(parts.get(session)?.values() ?? [])];
  if (!all.length) return undefined;
  return {
    handles: (method) => all.some((e) => e.handles(method)),
    call: (method, args) => all.find((e) => e.handles(method))!.call(method, args),
    view: (view) => all.reduce((v, e) => e.view(v), view),
    // What only some parts have: the first part that has it answers.
    keepRunsWith: (key, runsWith) => all.find((e) => e.keepRunsWith)?.keepRunsWith?.(key, runsWith),
    ownerOf: (channel) => all.find((e) => e.ownerOf)?.ownerOf?.(channel),
    turnOf: (channel) => all.find((e) => e.turnOf)?.turnOf?.(channel),
    ...(all.some((e) => e.pickOf) ? { pickOf: (channel: string, member: string) => all.find((e) => e.pickOf)!.pickOf!(channel, member) } : {}),
    pickFor: (channel, change) => all.find((e) => e.pickFor)?.pickFor?.(channel, change) ?? false,
    runnerList: () => all.find((e) => e.runnerList)?.runnerList?.() ?? [],
    setRunsWith: (workspaceId, runsWith) => all.find((e) => e.setRunsWith)?.setRunsWith?.(workspaceId, runsWith),
    ...(all.some((e) => e.memberModelConnect) ? { memberModelConnect: (port: number) => all.find((e) => e.memberModelConnect)!.memberModelConnect!(port) } : {}),
    ...(all.some((e) => e.sentinelModel) ? { sentinelModel: (owner: string, id: string, choice: ModelChoice, payer?: string) => all.find((e) => e.sentinelModel)!.sentinelModel!(owner, id, choice, payer) } : {}),
    pickedFor: (key) => all.find((e) => e.pickedFor)?.pickedFor?.(key),
    memberAgents: (peer) => all.find((e) => e.memberAgents)?.memberAgents?.(peer) ?? [],
    memberPlan: (peer, agent) => all.find((e) => e.memberPlan)?.memberPlan?.(peer, agent),
    ...(all.some((e) => e.answerAs) ? { answerAs: (peer, ask) => all.find((e) => e.answerAs)!.answerAs!(peer, ask) } : {}),
    ownGitHub: (peer) => all.find((e) => e.ownGitHub)?.ownGitHub?.(peer),
    gitEnvOf: (owner) => all.find((e) => e.gitEnvOf)?.gitEnvOf?.(owner) ?? {},
    memberRemoved: async (peer) => void (await Promise.all(all.map((e) => e.memberRemoved?.(peer)))),
  };
}

export const attachFactoryHost = (session: object, host: FactoryHost): void => void hosts.set(session, host);

const changeListeners = new WeakMap<object, Set<() => void>>();

/** Hear each factory method that ran here (the feed to members' links looks again, BLG-1640). */
export function onFactoryChanged(session: object, listener: () => void): () => void {
  const set = changeListeners.get(session) ?? new Set<() => void>();
  changeListeners.set(session, set);
  set.add(listener);
  return () => void set.delete(listener);
}

/** A factory method ran here: what members see may have changed. */
export function factoryChanged(session: object): void {
  for (const l of [...(changeListeners.get(session) ?? [])]) l();
}

/** Whether the host answers every `factory.update` step itself (the demo's). */
export const hostOwnsUpdate = (session: object): boolean => hosts.get(session)?.ownsUpdate === true;

/**
 * The host's own views, before any extension adds to them. Extension code (its `view` and anything
 * it calls) must read this, never `factoriesOf`: that runs the extensions' `view` again, which
 * recursed forever on every factory (the Slack part read its id through it).
 */
export const hostFactoriesOf = (session: object): readonly FactoryView[] => hosts.get(session)?.list() ?? [];

/** The factories this Beluga is in: none without a host. */
export function factoriesOf(session: object): readonly FactoryView[] {
  const views = hostFactoriesOf(session);
  const ext = extensionOf(session);
  return ext && views.length ? [ext.view(views[0]!), ...views.slice(1)] : views;
}

/**
 * The Runs With picked when work started on this factory (BLG-1572: startChat, startWorktree,
 * plans.create and sentinel.create take one), kept for its runs. Not a factory, or none picked: nothing.
 */
export function keepRunsWith(session: object, key: string | undefined, runsWith: unknown): void {
  if (!key || runsWith === undefined) return;
  extensionOf(session)?.keepRunsWith?.(key, RunsWith.parse(runsWith));
}

/** A factory method on this daemon's host, or the plain answer that factories aren't ready. */
export function factoryCall(session: object, method: Exclude<FactoryMethod, 'factory.list'>, args: readonly unknown[]): unknown {
  const host = hosts.get(session);
  const ext = extensionOf(session);
  // The factory here's own: the extension answers for it.
  if (host && ext?.handles(method) && args[0] === host.list()[0]?.id) return ext.call(method, args);
  if (!host) throw new Error(FACTORY_NOT_READY);
  return host.call(method, args);
}

/**
 * On a factory (BLG-1523): what a member may call, and which items they may not see. The daemon's
 * server asks it for every member's call, snapshot and action. Unset: a member is refused everything.
 */
export interface MemberPolicy {
  /** Why `peer` may not make this call, or undefined. */
  readonly refuses: (peer: string, method: string, args: readonly unknown[]) => string | undefined;
  /** Still a member here, and let in: one who left has no access of their own. */
  readonly isMember: (peer: string) => boolean;
  /** The workspace and plan ids `peer` may not see. */
  readonly hidden: (peer: string) => ReadonlySet<string>;
  /** Whose work a worktree is: the member whose .env files it may get (undefined: nobody's). */
  readonly workOwner?: (workspaceId: string) => string | undefined;
  /** The member's own work, or work they are let in to: whose dev servers open on their computer (BLG-1702). */
  readonly worksIn?: (peer: string, workspaceId: string) => boolean;
  /** Work the member may write in: their own, one they are let in to, or an Open one. */
  readonly mayPostIn?: (peer: string, workspaceId: string) => boolean;
  /** Whether a sentinel's owner unlocked it, so every member may change it. */
  readonly unlocked?: (sentinel: string) => boolean;
  /** Whose Inbox a chat or worktree is in, and how that member sorts theirs (undefined: they haven't said). */
  readonly sorter?: (workspaceId: string) => { readonly peer: string; readonly sorting?: Sorting } | undefined;
  /** Everyone each chat and worktree is sorted for, by its id: the member it shows as, and whom they let in. */
  readonly people?: () => ReadonlyMap<string, readonly string[]>;
  /** How a member sorts their chats (undefined: they haven't said). */
  readonly sortingFor?: (peer: string) => Sorting | undefined;
  /** The factory's admins (told what waits for a member who's away). */
  readonly admins: () => readonly string[];
  /** A chat's or worktree's owner and access (undefined: not here). */
  readonly owned?: (workspaceId: string) => OwnedLike | undefined;
  /** Work a member moved here (BLG-1536): Open or Private as they picked it (it's theirs already). */
  readonly arrived?: (workspaceId: string, access: 'open' | 'private') => void;
}

const policies = new WeakMap<object, MemberPolicy>();

export const attachMemberPolicy = (session: object, policy: MemberPolicy): void => void policies.set(session, policy);
export const memberPolicyOf = (session: object): MemberPolicy | undefined => policies.get(session);
