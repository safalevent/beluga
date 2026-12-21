/**
 * When done (BLG-973): where a new worktree's work goes each time its agent finishes. On its
 * branch (you ship it), or Straight to main (it lands on its base in the main folder).
 *
 * Its default is set twice: for all projects (Settings › Worktrees, `whenDone`) and for one project
 * (Project Settings, `ProjectScripts.whenDone`; unset: use the global one). A pick made for one
 * worktree (the New Worktree page, start_task's `then`) always wins over both.
 */
export const WHEN_DONE_PICKS = ['branch', 'land'] as const;
export type WhenDonePick = (typeof WHEN_DONE_PICKS)[number];
export const WHEN_DONE_DEFAULT: WhenDonePick = 'branch';

/** The branch a worktree lands on: its base, without its remote ("origin/main" → "main"). */
export const landTarget = (base: string): string => base.replace(/^origin\//, '') || 'main';

/** What a project resolves to: its own pick, else the global one, else On its branch. */
export const whenDoneOf = (project: WhenDonePick | undefined, global: WhenDonePick | undefined): WhenDonePick => project ?? global ?? WHEN_DONE_DEFAULT;

/** The project's side the resolution reads (a Project, or the Mac's copy of one). */
export interface WhenDoneProject {
  readonly scripts?: { readonly whenDone?: WhenDonePick };
  readonly plastic?: { readonly native?: true; readonly pendingChanges?: true };
}

/**
 * Whether a new worktree here, with no pick of its own, goes Straight to main. A Plastic project set
 * to Pending changes (Project Settings) keeps that: the When done default never turns it off.
 */
export function landsByDefault(project: WhenDoneProject | undefined, global: WhenDonePick | undefined): boolean {
  if (project?.plastic?.native && project.plastic.pendingChanges) return false;
  return whenDoneOf(project?.scripts?.whenDone, global) === 'land';
}
