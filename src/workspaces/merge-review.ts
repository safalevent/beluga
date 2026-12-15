import { shortBranch } from '../shared/branch-label.js';
import type { AppState } from '../core/store.js';
import type { MergePreview } from './merge-preview.js';
import type { Workspace } from './types.js';

/**
 * Before you merge a worktree: what's fine, what to know, and what stands in the way, in plain
 * words. Pure, so it's tested on its own; the Mac's Merge sheet and the phone's (companion.mergeCheck) both use it (tests/mac-merge-review.test.ts).
 */

export type CheckTone = 'ok' | 'info' | 'block';

export interface MergeCheck {
  readonly id: string;
  readonly tone: CheckTone;
  readonly text: string;
  /** What fixes it from here: commit this worktree's changes, let Claude merge and resolve, or put the main folder back on the target branch. */
  readonly fix?: 'commit' | 'claude' | 'switch';
}

export interface MergeReview {
  readonly checks: readonly MergeCheck[];
  readonly canMerge: boolean;
  /** The button: "Squash and Merge" (several commits become one, BLG-1234), or "Merge 1 Commit". */
  readonly confirm: string;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const listed = (files: readonly string[], max = 3): string => (files.length > max ? `${files.slice(0, max).join(', ')} and ${files.length - max} more` : files.join(', '));

/** A Plastic task (plastic-tasks.ts taskMergePreview): it merges on the Plastic server, not in the main folder. */
function reviewPlasticMerge(p: MergePreview, mainOn: string | undefined): MergeReview {
  const checks: MergeCheck[] = [];
  // A worked-on branch set in Project Settings: where the main folder is doesn't matter.
  const fixed = p.plastic?.workedOn;
  if (p.uncommitted > 0) checks.push({ id: 'uncommitted', tone: 'block', text: `${plural(p.uncommitted, 'pending change')} in this task aren’t checked in, so they wouldn’t come along. Check in first.`, fix: 'commit' });
  if (p.commitCount === 0) checks.push({ id: 'nothing', tone: 'block', text: `Nothing to merge: ${p.into} already has everything in ${p.from}.` });
  if (fixed) {
    if (fixed !== p.into) checks.push({ id: 'branch', tone: 'info', text: `This task began from ${p.into}, and new tasks start from ${fixed} now. It merges into ${p.into}.` });
  } else if (mainOn === '') checks.push({ id: 'branch', tone: 'block', text: 'Switch the main folder to a branch in Plastic first.' });
  else if (mainOn && mainOn !== p.into) checks.push({ id: 'branch', tone: 'info', text: `This task began from ${p.into}, and your main folder is on ${mainOn} now. It merges into ${p.into}.` });
  if (p.conflicts?.length) checks.push({ id: 'conflicts', tone: 'block', text: `${plural(p.conflicts.length, 'file')} would conflict: ${listed(p.conflicts)}. Your agent can bring ${p.into} in here and resolve them, and the merge follows.`, fix: 'claude' });
  else if (p.conflicts && p.commitCount > 0) checks.push({ id: 'conflicts', tone: 'ok', text: 'No conflicts' });
  if (fixed && mainOn !== undefined) checks.push({ id: 'folder', tone: 'ok', text: `Merges on Plastic. Your main folder isn’t on ${p.into}, so it stays as it is` });
  else checks.push({ id: 'folder', tone: 'ok', text: `Merges on Plastic: your main folder updates too when it’s on ${p.into} with nothing pending` });
  if (p.newOnTarget > 0) checks.push({ id: 'newer', tone: 'info', text: `${p.into} has ${plural(p.newOnTarget, 'newer changeset')} that ${p.from} doesn’t. The merge keeps both.` });
  const canMerge = !checks.some((c) => c.tone === 'block');
  return { checks, canMerge, confirm: canMerge ? `Merge into ${shortBranch(p.into)}` : 'Merge' };
}

export function reviewMerge(p: MergePreview): MergeReview {
  if (p.plastic) return reviewPlasticMerge(p, p.plastic.mainOn);
  const checks: MergeCheck[] = [];
  const onTarget = !p.folderOn || p.folderOn === p.into;
  if (p.uncommitted > 0) checks.push({ id: 'uncommitted', tone: 'block', text: `${plural(p.uncommitted, 'uncommitted file')} in this worktree wouldn’t come along. Commit first.`, fix: 'commit' });
  if (p.commitCount === 0) checks.push({ id: 'nothing', tone: 'block', text: `Nothing to merge: ${p.into} already has everything in ${p.from}.` });
  if (!onTarget) {
    // A detached HEAD reads "HEAD" from git: say what it means instead.
    const where = p.folderOn === 'HEAD' ? 'isn’t on a branch (a detached HEAD)' : `is on ${p.folderOn}`;
    // Clean: one click switches it back. Changes there: switching waits until they're committed or stashed.
    const clean = !p.folderChanges.length;
    checks.push({ id: 'branch', tone: 'block', text: `Your main folder ${where}, not ${p.into}. ${clean ? `Switch it to ${p.into} to merge.` : `Switch it back to ${p.into} first.`}`, ...(clean ? { fix: 'switch' as const } : {}) });
  }
  if (p.folderChanges.length) checks.push({ id: 'dirty', tone: 'info', text: `Your main folder has uncommitted changes (${listed(p.folderChanges)}). They stay as they are. If they clash with this work, nothing is merged.` });
  if (p.conflicts?.length) checks.push({ id: 'conflicts', tone: 'block', text: `${plural(p.conflicts.length, 'file')} would conflict: ${listed(p.conflicts)}. Claude can merge it and resolve them.`, fix: 'claude' });
  else if (p.conflicts && p.commitCount > 0) checks.push({ id: 'conflicts', tone: 'ok', text: 'No conflicts' });
  if (onTarget && !p.folderChanges.length) checks.push({ id: 'folder', tone: 'ok', text: `Your main folder is on ${p.into}, with no uncommitted changes` });
  if (p.newOnTarget > 0) checks.push({ id: 'newer', tone: 'info', text: `${p.into} has ${plural(p.newOnTarget, 'newer commit')} that ${p.from} doesn’t. The merge keeps both.` });
  const canMerge = !checks.some((c) => c.tone === 'block');
  return { checks, canMerge, confirm: !canMerge ? 'Merge' : p.commitCount > 1 ? 'Squash and Merge' : `Merge ${plural(p.commitCount, 'Commit')}` };
}

/** The branch a worktree merges into, as the toolbar names it before asking ("main"). */
export function mergeTargetOf(state: Pick<AppState, 'projects'>, ws: Workspace): string {
  const project = state.projects.find((p) => p.id === ws.projectId);
  const base = (ws.base ?? project?.base ?? 'HEAD').replace(/^origin\//, '');
  return base === 'HEAD' ? (project?.sync?.branch ?? 'main') : base;
}
