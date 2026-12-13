/**
 * A task a chat started (task_start) ended its run or asks something (BLG-1258): Beluga says so in
 * that chat as its own line, never as a message from a person. Both screens draw it as a compact
 * notice: the task's chip, what happened, and its worktree. Browser-safe.
 */

/** What happened in the task's run. */
export type TaskRunOutcome = 'done' | 'failed' | 'stopped' | 'question' | 'plan' | 'approval';

/** A task-run notice: which task, where it runs, and what happened. */
export interface TaskRunMark {
  /** The task's key ("BLG-12"), or its worktree's name when no task has it. */
  readonly key: string;
  /** Its worktree's id: the notice links to it. */
  readonly worktree?: string;
  readonly outcome: TaskRunOutcome;
}

/** The words after the key, as the notice and the agent's prompt say them. */
export const TASK_RUN_WORDS: Readonly<Record<TaskRunOutcome, string>> = {
  done: 'finished its run',
  failed: 'ended with an error',
  stopped: 'was stopped',
  question: 'asks a question',
  plan: 'asks to approve its plan',
  approval: 'waits for the user’s approval',
};

/** The short label a notice shows for its outcome. */
export const TASK_RUN_LABEL: Readonly<Record<TaskRunOutcome, string>> = {
  done: 'Finished',
  failed: 'Ended with an error',
  stopped: 'Stopped',
  question: 'Needs an answer',
  plan: 'Needs an answer',
  approval: 'Needs your approval',
};

/** How a notice looks: calm for a finished run, a warning tone when it needs you, an error tone for a failure. */
export const taskRunTone = (outcome: TaskRunOutcome): 'ok' | 'warn' | 'error' | 'muted' =>
  outcome === 'done' ? 'ok' : outcome === 'failed' ? 'error' : outcome === 'stopped' ? 'muted' : 'warn';

/** A notice in plain words ("BLG-12 finished its run"), where it's drawn as text (the phone, a log, search). */
export const taskRunText = (mark: TaskRunMark): string => `${mark.key} ${TASK_RUN_WORDS[mark.outcome]}`;

const KEY = /^[A-Za-z][\w.-]{0,80}$/;
const OUTCOMES = Object.keys(TASK_RUN_WORDS) as TaskRunOutcome[];

/** A mark as stored: kept only when it has a sane key and a known outcome. */
export function cleanTaskRunMark(raw: unknown): TaskRunMark | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { key, worktree, outcome } = raw as { key?: unknown; worktree?: unknown; outcome?: unknown };
  if (typeof key !== 'string' || !KEY.test(key) || !OUTCOMES.includes(outcome as TaskRunOutcome)) return undefined;
  return { key, outcome: outcome as TaskRunOutcome, ...(typeof worktree === 'string' && /^[\w-]{1,80}$/.test(worktree) ? { worktree } : {}) };
}

/** An older notice's words exactly ("RAT-2204 finished its run"): before BLG-1258 they were saved as the owner's message. */
const OLD = new RegExp(`^([A-Za-z][\\w.-]{0,80}) (${OUTCOMES.map((o) => TASK_RUN_WORDS[o].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`);

/**
 * A chat line saved before BLG-1258: Beluga's notice, kept as a message from you. Only your own
 * line (not an agent's, not a friend's, not sent by an app) whose words are exactly a notice's.
 */
export function oldTaskRunNotice(item: { readonly type: string; readonly from?: string; readonly byAgent?: boolean; readonly text?: string; readonly via?: unknown; readonly fromApp?: string }, selfId: string): TaskRunMark | undefined {
  if (item.type !== 'chat' || item.byAgent || item.from !== selfId || item.via || item.fromApp || typeof item.text !== 'string') return undefined;
  const hit = OLD.exec(item.text.trim());
  if (!hit) return undefined;
  const outcome = OUTCOMES.find((o) => TASK_RUN_WORDS[o] === hit[2]);
  return outcome ? { key: hit[1]!, outcome } : undefined;
}

/** The name an agent's prompt gives for a request Beluga sends: never the user's. */
export const BELUGA_ASKER = 'Beluga (an automatic notice, not your user)';
