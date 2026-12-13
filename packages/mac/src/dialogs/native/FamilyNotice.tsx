import { type ReactElement, useEffect, useState } from 'react';
import { lossWords, threadsGo } from '@beluga/shared/threads.js';
import type { DeleteLoss, DeletePlan } from '@beluga/workspaces/types.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { threadFamily } from '../../lib/thread-family.js';
import s from './menus.module.css';

/** How long Delete waits on the unpushed-commits check before letting you choose anyway: a busy Beluga can answer very late. */
export const DELETE_CHECK_MS = 10_000;

/** What goes with the picked chats: a plain statement, as it's no choice (core/threads/family.ts). */
export interface FamilyNotice {
  readonly box: ReactElement | null;
  /** Deleting their threads loses work (uncommitted files, commits pushed nowhere), or Beluga could not tell. */
  readonly loses: boolean;
  /** Every thread is checked, or the check took too long and the box says which ones are not. */
  readonly checked: boolean;
  /** The threads that the box names: what a delete must say you were told of (WorkspaceController.remove). */
  readonly told: readonly string[];
}

/**
 * The part of an archive or delete dialog about the chats' threads and the worktrees in their
 * folders: how many go, how many work and would stop, and for a delete what each one would lose.
 * `own`: a delete names what the picked worktrees themselves would lose too (a sidebar batch, which
 * has no dialog of its own for each).
 */
export function useFamilyNotice(picked: string | readonly string[], action: 'archive' | 'delete', own = false): FamilyNotice {
  const family = useApp((st) => {
    const f = threadFamily(st, picked, action);
    const named = (ids: readonly string[]) => ids.flatMap((id) => findWorkspace(st.projects, id) ?? []).map((w) => ({ id: w.id, name: w.name, worktree: w.kind === 'worktree' }));
    return { ...f, threads: named(f.ids), own: own ? named(typeof picked === 'string' ? [picked] : picked).filter((w) => w.worktree) : [] };
  }, sameDeep);
  const deleting = action === 'delete';
  const asked = deleting ? [...family.own, ...family.threads.filter((t) => t.worktree && !family.own.some((o) => o.id === t.id))] : [];
  const { answers, done } = useChecks<DeleteLoss>(asked.map((t) => t.id), (api, id) => api.workspaces.deleteLoss(id));
  // No answer (late, or it failed) is named too: it is no "nothing to lose".
  const losses = asked.flatMap((t): Array<{ id: string; name: string; loss: DeleteLoss | undefined }> => {
    const loss = answers.get(t.id);
    if (loss === undefined) return done ? [{ ...t, loss: undefined }] : [];
    return loss === 'unknown' ? [{ ...t, loss: undefined }] : loss.files || loss.unpushed ? [{ ...t, loss }] : [];
  });
  const one = typeof picked === 'string' || picked.length === 1;
  if (!family.count && !family.handmade.length && !asked.length) return { box: null, loses: false, checked: true, told: [] };
  const hand = family.handmade.length;
  const box = (
    <div data-family-notice="">
      {family.count ? <p>{threadsGo(action, family, one).join(' ')}</p> : null}
      {losses.length ? (
        <>
          <p>
            <strong>{family.own.length ? 'Work you would lose:' : 'Work you would lose in these threads:'}</strong>
          </p>
          <ul className={s.subjects}>
            {losses.map((t) => (
              <li key={t.id}>
                <strong>{t.name}</strong>: {t.loss ? lossWords(t.loss) : 'Beluga could not check it'}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {done ? null : <p className={s.muted}>{family.own.length ? 'Checking the worktrees for work that would be lost…' : 'Checking the threads for work that would be lost…'}</p>}
      {hand ? (
        <p>{`${hand === 1 ? 'One worktree in the chat’s folder goes' : `${hand} worktrees in the chat’s folder go`} too. Branches stay, and one with work of yours in it is kept.`}</p>
      ) : null}
    </div>
  );
  return { box, loses: losses.length > 0, checked: done, told: losses.map((t) => t.id) };
}

/**
 * What each worktree's branch would lose: `unknown` when Beluga could not tell. `done`: all answered,
 * or DELETE_CHECK_MS passed. One with no answer by then is not in the map, and is as unknown.
 */
export function useDeletePlans(ids: readonly string[]): { readonly plans: ReadonlyMap<string, DeletePlan | null | 'unknown'>; readonly done: boolean } {
  const { answers, done } = useChecks<DeletePlan | null>(ids, (api, id) => api.workspaces.deletePlan(id).then((p) => p ?? null));
  return { plans: answers, done };
}

type Api = ReturnType<typeof useApi>;

/** One question for each worktree, asked once the dialog opens: the map fills as answers come, and a late one still lands. */
function useChecks<T extends DeleteLoss | DeletePlan | null>(ids: readonly string[], ask: (api: Api, id: string) => Promise<T | undefined>): { readonly answers: ReadonlyMap<string, T | 'unknown'>; readonly done: boolean } {
  const api = useApi();
  const key = ids.join('\n');
  const [answers, setAnswers] = useState<ReadonlyMap<string, T | 'unknown'>>(new Map());
  // The ids whose time is up, not a yes or no: threads that came into the dialog since have their own.
  const [late, setLate] = useState<string>();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => live && setLate(key), DELETE_CHECK_MS);
    for (const id of ids) {
      const put = (answer: T | 'unknown'): void => {
        if (live) setAnswers((was) => new Map([...was, [id, answer]]));
      };
      ask(api, id).then((answer) => put(answer === undefined ? 'unknown' : answer), () => put('unknown'));
    }
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, key]);
  return { answers, done: late === key || ids.every((id) => answers.has(id)) };
}
