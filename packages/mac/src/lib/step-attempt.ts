import type { Toast } from '@beluga/core/store.js';
import { errorWords, failureOf } from '@beluga/shared/step-failure.js';
import { openSheet } from './sheets.js';
import { whileBusy } from './ws-busy-model.js';

/** Where a step's warnings land: the store the daemon's toasts still reach (the Mac draws none since BLG-1411). */
interface ToastSource {
  readonly store: { getState(): { readonly toast?: Toast } };
}

/**
 * Run a branch step with the worktree busy, and never let it fail in silence (BLG-1428). It didn't go
 * when it threw, answered `{ ok: false }`, or the daemon said a warning or an error while it ran (what
 * a toast used to show): the step-failed alert says so, with Fix with Your Agent. No error is mapped
 * by hand: whatever it said is what the agent gets.
 * `work` returns undefined when it already showed its own answer (the GitHub trouble card).
 */
export function attemptStep(client: ToastSource, wsId: string, step: { readonly id: string; readonly label: string }, work: () => Promise<unknown>): Promise<void> {
  return tryStep(client, wsId, work).then(({ error, out }) => {
    const reason = error ? reasonOf(out) : undefined;
    if (error) openSheet({ kind: 'step_failed', wsId, step: step.id, label: step.label, error, ...(reason ? { reason } : {}) });
  });
}

/** Run a step with its worktree busy → what it answered, and why it didn't go. It shows nothing itself. */
export async function tryStep(client: ToastSource, wsId: string, work: () => Promise<unknown>): Promise<{ readonly error?: string; readonly out?: unknown }> {
  const before = client.store.getState().toast?.id;
  let error: string | undefined;
  let out: unknown;
  await whileBusy(wsId, async () => {
    try {
      out = await work();
      error = failureOf(out);
    } catch (err) {
      error = errorWords(err);
    }
    const said = client.store.getState().toast;
    if (!error && said && said.id !== before && (said.level === 'warn' || said.level === 'error')) error = said.text;
  });
  return { ...(error ? { error } : {}), out };
}

/** A failed answer's reason (`rebase`, `conflicts`…): the alert may offer its own fix for it. */
export function reasonOf(out: unknown): string | undefined {
  const reason = out && typeof out === 'object' ? (out as { reason?: unknown }).reason : undefined;
  return typeof reason === 'string' ? reason : undefined;
}

/** Something asked from a screen with no worktree to name failed: say why in a dialog with one button (the Mac draws no toasts). */
export function sayFailed(title: string, err: unknown): void {
  openSheet({ kind: 'confirm', title, message: errorWords(err), confirm: 'OK', cancel: false, run: () => undefined });
}
