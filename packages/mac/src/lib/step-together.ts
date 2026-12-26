import type { BranchState, BranchStep } from '@beluga/core/branch-state.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { GitTrouble } from '@beluga/shared/git-trouble.js';
import { showGitTrouble } from './git-trouble.js';
import { openSheet } from './sheets.js';
import { tryStep } from './step-attempt.js';
import { isBusy, whileBusy } from './ws-busy-model.js';

export interface TogetherTarget {
  readonly id: string;
  readonly name: string;
}

interface Together {
  readonly client: SocketClient;
  readonly chatId: string;
  readonly step: BranchStep;
  /** The step's words, for what didn't go ("Squash and Merge"). */
  readonly label: string;
  readonly targets: readonly TogetherTarget[];
  /** Where its branch stands right now. */
  readonly branchNow: (id: string) => BranchState | undefined;
  /** Whether its step may still run: its agent didn't start meanwhile, and no plan holds it. */
  readonly mayRun: (id: string, step: BranchStep) => boolean;
  readonly call: (id: string) => Promise<unknown>;
}

/** The chat's own key among the busy worktrees: its one button works until the last worktree is through. */
export const togetherKey = (chatId: string): string => `together:${chatId}`;

const troubleOf = (out: unknown): GitTrouble | undefined => (out && typeof out === 'object' ? (out as { trouble?: GitTrouble }).trouble : undefined);

/**
 * One step in several worktrees, one after the other. Each is looked at again right before its turn:
 * when its next step is another one by then (new changes, a conflict from the merge before it), it is
 * left alone. One that fails doesn't stop the rest. When all went, the header shows it; otherwise a
 * dialog says for each worktree how it went and why.
 */
export function takeTogether({ client, chatId, step, label, targets, branchNow, mayRun, call }: Together): Promise<void> {
  return whileBusy(togetherKey(chatId), async () => {
    const results: Array<TogetherTarget & { readonly error?: string; readonly trouble?: GitTrouble }> = [];
    for (const target of targets) {
      const now = branchNow(target.id);
      if (isBusy(target.id)) results.push({ ...target, error: 'Skipped: another step of it is still running' });
      else if (now?.steps[0]?.id !== step.id) results.push({ ...target, error: `Skipped: it changed meanwhile${now ? ` (${now.label})` : ''}` });
      else if (!mayRun(target.id, step)) results.push({ ...target, error: 'Skipped: its agent or its plan is at work on it now' });
      else {
        const { error, out } = await tryStep(client, target.id, () => call(target.id));
        const trouble = troubleOf(out);
        results.push({ ...target, ...(error ? { error } : {}), ...(trouble ? { trouble } : {}) });
      }
    }
    const failed = results.filter((r) => r.error || r.trouble);
    if (!failed.length) return;
    // GitHub couldn't be reached for any of them: one cause, and its card has the fix.
    const first = failed[0]!;
    if (failed.length === targets.length && failed.every((r) => r.trouble) && showGitTrouble(first.id, { ok: false, trouble: first.trouble! }, 'none')) return;
    openSheet({
      kind: 'confirm',
      title: `${label}: ${results.length - failed.length} of ${results.length} worktrees done`,
      message: 'To try one again, pick it in the menu of the button at the top.',
      list: results.map((r) => ({ name: r.name, text: r.error ?? (r.trouble ? 'Beluga couldn’t reach GitHub' : 'Done') })),
      confirm: 'OK',
      cancel: false,
      run: () => undefined,
    });
  });
}
