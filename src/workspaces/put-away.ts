/**
 * When Beluga may put a worktree away by itself (BLG-1708): the one rule for whoever decides it.
 * Nothing works in it or waits there, nobody asked to keep it, its pull request isn't open, it had no
 * activity for the days asked, and git says that nothing in it would be lost. Pure and browser-safe.
 */

const DAY_MS = 86_400_000;

/** What putting a worktree away for good would lose (undefined: couldn't tell, so it stays). */
export interface GitReading {
  /** Changes not committed. */
  readonly uncommitted: boolean;
  /** Commits that are neither pushed nor merged. */
  readonly unpushed: boolean;
}

/** The `kept` mark of a run_on_place copy you asked to keep. */
export const KEPT_ASKED = 'you kept it';
export const UNREADABLE = 'Beluga couldn’t read its git state';
export const NOT_COMMITTED = 'it has changes not committed';
export const NOT_PUSHED = 'it has commits not pushed';

/** Why it stays, from git; undefined: nothing would be lost. */
export function gitKeeps(git: GitReading | undefined): string | undefined {
  if (!git) return UNREADABLE;
  if (git.uncommitted) return NOT_COMMITTED;
  if (git.unpushed) return NOT_PUSHED;
  return undefined;
}

export interface PutAwayFacts {
  /** The last activity in it, its chat's included (epoch ms). */
  readonly lastAt: number;
  /** An agent, a thread or a question of it, or of the chat it works for, is at work or waits. */
  readonly busy: boolean;
  /** Its pull request is open. */
  readonly prOpen?: boolean;
  /** Someone asked to keep it. */
  readonly keepAsked?: boolean;
  /** Another tool made it: not Beluga's to put away. */
  readonly outside?: boolean;
}

/** Whether it is old and quiet enough that git decides. Git is only worth reading then. */
export const isDue = (f: PutAwayFacts, now: number, afterDays: number): boolean => !f.busy && !f.prOpen && !f.keepAsked && !f.outside && now - f.lastAt >= afterDays * DAY_MS;

/** Beluga suggests a quiet worktree after this long; one with nothing on its branch sooner. */
export const IDLE_AFTER = 14 * DAY_MS;
const NOTHING_NEW_AFTER = DAY_MS;

/** A live worktree as a screen knows it (git's last look, its pull request). */
export interface ShownFacts extends PutAwayFacts {
  readonly status?: { readonly changed: number; readonly ahead: number; readonly unpushed?: number } | undefined;
  readonly merged?: boolean;
}

export type ReadyReason = 'merged' | 'nothing_new' | 'idle';

/** Why a screen suggests putting it away now; undefined: it doesn't. Outside ones too: there a person decides. */
export function readyWhy(f: ShownFacts, now: number): ReadyReason | undefined {
  if (f.busy || f.prOpen || f.keepAsked || !f.status || f.status.changed > 0) return undefined;
  if (f.merged) return 'merged';
  const quiet = now - f.lastAt;
  if (f.status.ahead === 0) return quiet > NOTHING_NEW_AFTER ? 'nothing_new' : undefined;
  return quiet > IDLE_AFTER && !f.status.unpushed ? 'idle' : undefined;
}

/** Why an old, quiet one isn't suggested: work that is only there. Undefined: nothing holds it, or it isn't old. */
export function keptWhy(f: ShownFacts, now: number): string | undefined {
  if (f.busy || !f.status || f.merged || now - f.lastAt <= IDLE_AFTER) return undefined;
  return gitKeeps({ uncommitted: f.status.changed > 0, unpushed: Boolean(f.status.unpushed) });
}
