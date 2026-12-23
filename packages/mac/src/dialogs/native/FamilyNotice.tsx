import { type ReactElement, useEffect, useState } from 'react';
import { formatBytes } from '@beluga/shared/format.js';
import type { ArchivePreview } from '@beluga/workspaces/archive.js';
import { familyWord, lossWords, threadsGo } from '@beluga/shared/threads.js';
import { type DeleteLoss, type DeletePlan, stuckInArchive } from '@beluga/workspaces/types.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { useSlackOffer } from '../../lib/slack-offer.js';
import { threadFamily } from '../../lib/thread-family.js';
import { count } from './pick.js';
import s from './menus.module.css';

/** How long Delete waits on the unpushed-commits check before letting you choose anyway: a busy Beluga can answer very late. */
export const DELETE_CHECK_MS = 10_000;

/** What goes with the picked chats: a plain statement, as it's no choice (core/threads/family.ts). */
export interface FamilyNotice {
  /** With the offer of a summary for a Slack thread, when one of them came from Slack. */
  readonly box: ReactElement | null;
  /** Call right before the archive or the delete: it keeps what was picked about the Slack summary. */
  readonly answer: () => void;
  /** Deleting their threads loses work (uncommitted files, commits pushed nowhere), or Beluga could not tell. */
  readonly loses: boolean;
  /** What to call them: "threads", "worktrees"… */
  readonly word: string;
  /** Every thread is checked, or the check took too long and the box says which ones are not. */
  readonly checked: boolean;
  /** The threads that the box names: what a delete must say you were told of (WorkspaceController.remove). */
  readonly told: readonly string[];
  /** The git worktrees that go with an archive and have uncommitted files: what Commit & Archive commits. */
  readonly commits: readonly string[];
  /** The worktrees that go and still have their folder: their .env changes and what runs in them are the dialog's to show. */
  readonly worktrees: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

/**
 * The part of an archive or delete dialog about the chats' threads and the worktrees in their
 * folders: how many go, how many work and would stop, and for a delete what each one would lose.
 * `own`: a delete names what the picked worktrees themselves would lose too (a sidebar batch, which
 * has no dialog of its own for each).
 */
export function useFamilyNotice(picked: string | readonly string[], action: 'archive' | 'delete', own = false): FamilyNotice {
  const notice = useThreadsNotice(picked, action, own);
  const slack = useSlackOffer(typeof picked === 'string' ? [picked] : picked, action);
  const box = slack.box ? (
    <>
      {notice.box}
      {slack.box}
    </>
  ) : (
    notice.box
  );
  return { ...notice, box, answer: slack.answer };
}

function useThreadsNotice(picked: string | readonly string[], action: 'archive' | 'delete', own = false): Omit<FamilyNotice, 'answer'> {
  const family = useApp((st) => {
    const f = threadFamily(st, picked, action);
    const named = (ids: readonly string[]) => ids.flatMap((id) => findWorkspace(st.projects, id) ?? []).map((w) => ({ id: w.id, name: w.name, worktree: w.kind === 'worktree', live: w.kind === 'worktree' && !w.archived, changed: w.kind === 'worktree' && !w.plasticTask?.pendingMode ? (w.status?.changed ?? 0) : 0, plastic: Boolean(w.plasticTask), stuck: stuckInArchive(w), inChat: w.chat !== undefined }));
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
  // Archive keeps uncommitted work in these as in one archived on its own, and the dialog says so as that one's does.
  const kept = deleting ? [] : family.threads.filter((t) => t.changed && !t.stuck);
  const stuck = deleting ? [] : family.threads.filter((t) => t.stuck);
  // Those that stay aren't counted with what goes.
  const going = { ...family, count: family.count - stuck.length, worktrees: (family.worktrees ?? 0) - stuck.filter((t) => t.inChat).length };
  const commits = kept.filter((t) => !t.plastic).map((t) => t.id);
  const worktrees = family.threads.filter((t) => t.live && (deleting || !t.stuck)).map(({ id, name }) => ({ id, name }));
  const { answers: plans } = useChecks<ArchivePreview>(deleting ? [] : worktrees.map((t) => t.id), (api, id) => api.workspaces.archivePlan(id));
  const planOf = (id: string): ArchivePreview | undefined => { const p = plans.get(id); return p === 'unknown' ? undefined : p; };
  const freed = worktrees.reduce((n, t) => n + (planOf(t.id)?.dropBytes ?? 0), 0);
  const word = familyWord({ ...family, count: Math.max(2, family.count), worktrees: family.worktrees === family.count ? Math.max(2, family.count) : family.worktrees });
  const one = typeof picked === 'string' || picked.length === 1;
  if (!family.count && !family.handmade.length && !asked.length) return { box: null, loses: false, word, checked: true, told: [], commits, worktrees };
  const hand = family.handmade.length;
  const box = (
    <div data-family-notice="">
      {going.count ? <p>{threadsGo(action, going, one).join(' ')}</p> : null}
      {!deleting && worktrees.length ? (
        <p>
          Everything of yours in {worktrees.length === 1 ? 'it' : 'them'} is kept: uncommitted changes, new files, and ignored files like <code>.env</code>. Dependencies, builds and caches are cleared to save space{freed ? ` (${formatBytes(freed)} here)` : ''}, and the {worktrees.length === 1 ? 'folder goes' : 'folders go'}. Restoring brings {worktrees.length === 1 ? 'it' : 'them'} back.
        </p>
      ) : null}
      {kept.length ? (
        <>
          <ul className={s.subjects} data-family-kept="">
            {kept.map((t) => (
              <li key={t.id}>
                <strong>{t.name}</strong>: {t.plastic ? `${count(t.changed, 'pending file')}, checked in on its branch first` : count(t.changed, 'uncommitted file')}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {stuck.map((t) => (
        <p key={t.id}>
          <strong>{t.name}</strong> stays: {count(t.changed, 'pending file')} not landed yet, and no branch of its own to keep them.
        </p>
      ))}
      {worktrees.flatMap((t) => {
        const { unlanded, branchGoes } = planOf(t.id) ?? ({} as Partial<ArchivePreview>);
        return [
          ...(unlanded ? [<p key={`${t.id}:unlanded`}><strong>{t.name}</strong>: {count(unlanded.count, 'changeset')} not merged into <code>{unlanded.into}</code> yet. {unlanded.count === 1 ? 'It stays' : 'They stay'} on the branch.</p>] : []),
          ...(branchGoes ? [<p key={`${t.id}:branch`}><strong>{t.name}</strong>: its branch has nothing on it, so it’s removed too. Restoring makes it again.</p>] : []),
        ];
      })}
      {losses.length ? (
        <>
          <p>
            <strong>{family.own.length ? 'Work you would lose:' : `Work you would lose in these ${word}:`}</strong>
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
      {done ? null : <p className={s.muted}>{family.own.length ? 'Checking the worktrees for work that would be lost…' : `Checking the ${word} for work that would be lost…`}</p>}
      {hand ? (
        <p>{`${hand === 1 ? 'One worktree in the chat’s folder goes' : `${hand} worktrees in the chat’s folder go`} too. Branches stay, and one with work of yours in it is kept.`}</p>
      ) : null}
    </div>
  );
  return { box, loses: losses.length > 0, word, checked: done, told: losses.map((t) => t.id), commits, worktrees };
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
function useChecks<T extends DeleteLoss | DeletePlan | ArchivePreview | null>(ids: readonly string[], ask: (api: Api, id: string) => Promise<T | undefined>): { readonly answers: ReadonlyMap<string, T | 'unknown'>; readonly done: boolean } {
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
