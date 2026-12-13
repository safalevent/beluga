import type { DoneButton, ShipButton } from '@beluga/core/branch-state.js';

/**
 * The branch button's pinned steps (BLG-1260): pinned from its menu, or set in Settings › Workspaces.
 */

/** For work with no pull request yet. */
export const SHIP_BUTTON_CHOICES: ReadonlyArray<{ readonly value: ShipButton; readonly label: string; readonly detail: string }> = [
  { value: 'pr', label: 'Create PR', detail: 'Opens a pull request on GitHub.' },
  { value: 'merge', label: 'Squash and Merge', detail: 'Merges into main on this computer. You push later.' },
  { value: 'merge_push', label: 'Squash, Merge and Push', detail: 'Merges into main and pushes it to origin. Asks first.' },
];

export const isShipButton = (v: string): v is ShipButton => SHIP_BUTTON_CHOICES.some((c) => c.value === v);

/** Once a worktree's work is merged (or its PR closed). */
export const DONE_BUTTON_CHOICES: ReadonlyArray<{ readonly value: DoneButton; readonly label: string; readonly detail: string }> = [
  { value: 'archive', label: 'Archive', detail: 'Puts the worktree away. Its branch and chat are kept.' },
  { value: 'continue_after_merge', label: 'Continue After Merge', detail: 'Starts the branch again from the latest main.' },
  { value: 'delete', label: 'Delete', detail: 'Removes the worktree. It asks first.' },
];

export const isDoneButton = (v: string): v is DoneButton => DONE_BUTTON_CHOICES.some((c) => c.value === v);
