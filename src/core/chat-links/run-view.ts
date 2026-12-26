import type { DomainState } from '../store.js';

/**
 * What one run may see and do on a computer that several people use: a factory, where each chat has an
 * owner. The factory makes it (factory/run-view.ts) with the rules it has for a member's app. Any other
 * computer has none, and a run there sees all of its owner's chats.
 *
 * `acts`: the member the run works for, set by the daemon. No tool argument reaches it.
 */
export interface RunView {
  /** The state without what this member may not see: a chat left out reads as one that does not exist. */
  readonly state: () => DomainState;
  /** Something of that state read from elsewhere (a saved conversation), cleaned the same way. */
  readonly clean: <T>(value: T) => T | undefined;
  /** Whether the run may name a chat of this computer. */
  readonly sees: (channel: string) => boolean;
  /** Why the run may not do what this app method does to a chat or worktree; undefined: it may. */
  readonly refuses: (method: RunMethod, workspaceId: string) => string | undefined;
  /** Do this as the member's own app would, for what asks who calls (the factory's own view). */
  readonly asMember: <T>(work: () => T) => T;
  /** A chat's title as another chat shows it: only when everyone who reads that one may see the first. */
  readonly titleIn: (channel: string, shownIn: string, title: string) => string;
}

/** The app's own methods that the tools of a run stand for: the factory's owner rule is asked about them. */
export type RunMethod = 'session.submit' | 'session.setAutopilot' | 'workspaces.merge' | 'workspaces.archive' | 'workspaces.restore' | 'workspaces.remove' | 'workspaces.rename' | 'triage.settle' | 'threads.stop';

/** Makes the view of a run in `channel`; `acts` is read again at each use, as a run can stop being one member's. */
export type RunViews = (channel: string, acts: () => string | undefined) => RunView | undefined;
