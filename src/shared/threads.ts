/**
 * A thread: a chat that another agent started through the thread tools (core/threads). The child is
 * a normal workspace chat with this record on it; its harness and model stay in WorkspaceRecord.agent
 * and WorkspaceRecord.model. Browser-safe: types and defaults only.
 */

export type ThreadEnd = 'done' | 'failed' | 'stopped' | 'interrupted';
/** `waiting_limit`: its turn stopped on your usage limit, and Beluga's auto-continue sends it on after the reset (shared/auto-continue.ts). */
export type ThreadState = 'queued' | 'running' | 'needs_you' | 'waiting_limit' | ThreadEnd;

/** The states where a thread's turn has ended (a status wait ends on these, and on needs_you). */
export const THREAD_ENDS: readonly ThreadEnd[] = ['done', 'failed', 'stopped', 'interrupted'];

/** A thread's state in words, on both screens. */
export const THREAD_WORDS: Readonly<Record<ThreadState, string>> = { queued: 'Queued', running: 'Running', needs_you: 'Needs you', waiting_limit: 'Waiting for limit', done: 'Done', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' };

/** A thread that is not settled: its row stays in view, whatever the cap. */
export const isThreadWorking = (state: ThreadState): boolean => state === 'queued' || state === 'running' || state === 'needs_you' || state === 'waiting_limit';

/** Needs you, then working, then finished: the order of a chat's list of threads. */
export const threadRank = (state: ThreadState): number => (state === 'needs_you' ? 0 : isThreadWorking(state) ? 1 : 2);

export interface ThreadOutcome {
  readonly state: ThreadEnd;
  readonly summary: string;
  readonly at: number;
  /** The parent has it, or was never owed it (a person's turn). False: it still has to reach the parent. */
  readonly delivered: boolean;
  /** On a factory: the member that the turn acted for (unset: nobody). */
  readonly actsFor?: string;
}

/**
 * Where a worktree thread's work went when its result reached the parent (BLG-1614). `merged`: its
 * commits are on the parent's branch now. `conflict` and `refused`: they are not, and Beluga changed
 * nothing. `apart`: it cannot come back by itself (another project, or a parent with no branch).
 */
export type ThreadWorkBack =
  | { readonly kind: 'merged'; readonly into: string }
  | { readonly kind: 'conflict'; readonly into: string; readonly files: readonly string[] }
  | { readonly kind: 'refused'; readonly into: string; readonly why: string }
  | { readonly kind: 'apart' };

export interface ThreadWork {
  readonly branch: string;
  readonly project: string;
  /** Its own commits: not on the parent's branch (or, apart, not on the project's base). */
  readonly commits: number;
  /** Files changed in its worktree and in no commit: they never come back by themselves. */
  readonly uncommitted: number;
  /** Every one of its commits is on a remote. */
  readonly pushed: boolean;
  readonly back: ThreadWorkBack;
}

export interface ThreadRecord {
  /** The channel that started it: ws:<id>, a Your Mac chat or a plan home. */
  readonly parent: string;
  readonly parentTitle: string;
  /** The channel at the top of its tree. */
  readonly root: string;
  /** How far under the root: a root's child is 1. */
  readonly depth: number;
  readonly task: string;
  /** The request that brought the task. */
  readonly by?: string;
  readonly startedAt: number;
  /** On a factory: the member that the run that started it acted for (none: nobody's). Its result acts for them too. */
  readonly actsFor?: string;
  /** The parent's request key: the same key returns this thread. */
  readonly key?: string;
  /** A read-only chat (thread_start where=read): questions only, whatever folder it is in. */
  readonly readOnly?: true;
  /** Requests whose results the parent is owed. A person's turn is not in it. */
  readonly owed: readonly string[];
  readonly outcome?: ThreadOutcome;
  readonly stopped?: { readonly by: 'person' | 'agent'; readonly at: number };
  /** Its owed turn stopped on your usage limit: Beluga's auto-continue sends it on at `at`. `summary`: the limit's words, the result if it does not. */
  readonly limit?: { readonly at: number; readonly summary: string };
  /**
   * The parent went and this thread stayed (it could not go with it, or a person kept it, before
   * threads followed their chat): it stands on its own, with parentTitle as words and no link.
   */
  readonly parentGone?: true;
}

/** What goes with a chat, counted. `worktrees`: how many of `count` are worktrees the chat works in, not threads (unset: none). */
export interface FamilyTally {
  readonly count: number;
  readonly running: number;
  readonly worktrees?: number | undefined;
}

/** What to call them: "thread", "worktrees", "threads and worktrees". */
export function familyWord({ count, worktrees }: Pick<FamilyTally, 'count' | 'worktrees'>): string {
  if (worktrees && worktrees < count) return 'threads and worktrees';
  return `${worktrees ? 'worktree' : 'thread'}${count === 1 ? '' : 's'}`;
}

/**
 * What an archive or a delete says about the chat's threads and worktrees, which always go with it (core/threads/family.ts).
 * A statement, not a question: both screens use these words. `one`: one chat is picked.
 */
export function threadsGo(action: 'archive' | 'delete', family: FamilyTally, one = true): readonly string[] {
  if (!family.count) return [];
  const it = one ? 'it' : 'them';
  const many = family.count > 1;
  const who = `${one ? 'Its' : 'Their'} ${many ? `${family.count} ${familyWord(family)} are` : `${familyWord(family)} is`}`;
  const working = family.running ? [`${family.running} ${family.running === 1 ? 'is' : 'are'} working now and will stop.`] : [];
  if (action === 'delete') return [`${who} deleted with ${it}: folders, branches and conversations.`, ...working];
  // Archive: one line for what goes and comes back, one for what stops. Short enough to read at a glance.
  const go = `${one ? 'Its' : 'Their'} ${many ? `${family.count} ${familyWord(family)} go` : `${familyWord(family)} goes`} with ${it}, and ${many ? 'come' : 'comes'} back with ${it}.`;
  return [go, ...working];
}

/**
 * The work a delete drops, in words: "2 uncommitted files, 1 commit pushed nowhere". `unchecked`: the
 * remote could not be reached, so those commits may be pushed: it says so instead (BLG-1315).
 */
export function lossWords(loss: { readonly files: number; readonly unpushed: number; readonly unchecked?: boolean }): string {
  const n = (k: number, one: string): string => `${k} ${one}${k === 1 ? '' : 's'}`;
  const commits = loss.unchecked ? `${n(loss.unpushed, 'commit')} Beluga could not check (remote not reached)` : `${n(loss.unpushed, 'commit')} pushed nowhere`;
  return [loss.files ? n(loss.files, 'uncommitted file') : '', loss.unpushed ? commits : ''].filter(Boolean).join(', ');
}

/**
 * What deleting a project says about threads (core/threads/family.ts, projectFamily), one paragraph of
 * sentences each: `away`, those its chats started in other projects, and `guests`, those in it that
 * chats elsewhere started.
 */
export function projectThreadsGo(away: FamilyTally, guests: FamilyTally): ReadonlyArray<readonly string[]> {
  const working = (n: number): string[] => (n ? [`${n} ${n === 1 ? 'is' : 'are'} working now and will stop.`] : []);
  const out: string[][] = [];
  if (away.count)
    out.push([
      away.count === 1 ? `Its chats have 1 ${familyWord(away)} in another project.` : `Its chats have ${away.count} ${familyWord(away)} in other projects.`,
      ...(away.count === 1 ? ['It is archived with its chat: its branch and uncommitted work are kept.'] : ['They are archived with their chats: their branches and uncommitted work are kept.']),
      ...working(away.running),
      `To bring ${away.worktrees ? 'them' : 'threads'} back, add the project again and restore their chat.`,
    ]);
  if (guests.count) out.push([guests.count === 1 ? '1 thread in this project was started by a chat outside it. The thread is archived, and that chat stays.' : `${guests.count} threads in this project were started by chats outside it. The threads are archived, and those chats stay.`, ...working(guests.running)]);
  return out;
}

export interface ThreadLimits {
  /** How deep a tree goes. */
  readonly depth: number;
  /** Threads working or queued in one tree. */
  readonly treeRunning: number;
  /** Threads in one tree that are not archived. */
  readonly treeLive: number;
  /** Threads working or queued on this Mac. */
  readonly macRunning: number;
}

export const THREAD_LIMITS_DEFAULT: ThreadLimits = { depth: 3, treeRunning: 8, treeLive: 30, macRunning: 16 };
export const THREAD_LIMITS_MAX: ThreadLimits = { depth: 8, treeRunning: 64, treeLive: 500, macRunning: 128 };

/** Where a person raises a limit. */
export const THREAD_LIMITS_WHERE = 'Settings › Agent › Thread limits';

/** The rows of that place, with the values each one offers. A refusal names the row. */
export const THREAD_LIMIT_ROWS: ReadonlyArray<{ readonly key: keyof ThreadLimits; readonly label: string; readonly detail: string; readonly presets: readonly number[] }> = [
  { key: 'depth', label: 'Levels of threads', detail: 'How deep a chat’s threads go: a thread that starts a thread is one level more.', presets: [1, 2, 3, 4, 5, 8] },
  { key: 'treeRunning', label: 'Working at once in one chat’s tree', detail: 'Threads working or queued under one chat.', presets: [4, 8, 16, 32, 64] },
  { key: 'treeLive', label: 'Kept in one chat’s tree', detail: 'Threads under one chat that are not archived.', presets: [10, 30, 100, 250, 500] },
  { key: 'macRunning', label: 'Working at once on this computer', detail: 'Threads working or queued in all your chats.', presets: [8, 16, 32, 64, 128] },
];

/**
 * A thread started on another place (BLG-1667, BLG-1683): its chat lives there; this computer keeps
 * this record (on disk, and in the store for the Threads panel), follows its turn over the place's
 * link, and delivers its answer to the parent like a local thread's.
 */
export interface AwayThread {
  /** Its id here ("away:<uuid>"), for thread_status, thread_stop and the panel. */
  readonly id: string;
  readonly parent: string;
  readonly place: string;
  readonly placeName: string;
  /** Its worktree there. */
  readonly worktree: string;
  readonly title: string;
  readonly task: string;
  readonly agent?: string;
  readonly model?: string;
  readonly startedAt: number;
  /** Running there until its turn ends (or the place says it's gone). */
  readonly state: 'running' | ThreadEnd;
  readonly outcome?: { readonly summary: string; readonly at: number; readonly delivered: boolean };
  readonly stopped?: { readonly by: 'person' | 'agent'; readonly at: number };
}
