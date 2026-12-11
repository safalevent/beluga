/**
 * A new project for a plan's work (BLG-37), when you or the planning agent ask for one: a new git
 * project Beluga makes, named from the plan's goal (or by the agent), so its worktrees, milestone
 * merges and Merge Here work as in any project. A plan never gets one by itself.
 */

/** What `projectId` means "no project" (the sidebar's Chats; see workspaces/manager.ts CHATS_PROJECT). */
export const NO_PROJECT = 'chats';

const MAX_WORDS = 5;
/** Small words a folder name is better without ("plan a trip to Rome": plan-trip-rome). */
const FILLER = new Set(['a', 'an', 'the', 'to', 'in', 'on', 'of', 'for', 'and', 'or', 'with', 'my', 'our', 'your', 'at', 'by', 'from', 'into']);
const MAX_NAME = 40;
export const FALLBACK_FOLDER = 'new-plan';

/** Whether a plan's start names no project: none given, empty, or the Chats space. */
export const isProjectless = (projectId: string | undefined): boolean => !projectId || projectId === NO_PROJECT;

/** A folder name from the goal: its first few words (small ones left out), lower case, joined by dashes (no dots, slashes or spaces). */
export function folderNameFor(goal: string): string {
  const words = goal
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w && !FILLER.has(w))
    .slice(0, MAX_WORDS);
  const name = words.join('-').slice(0, MAX_NAME).replace(/-+$/, '');
  return name || FALLBACK_FOLDER;
}

/** `name`, or `name-2`, `name-3`… when that one is taken. */
export function freeName(name: string, taken: (candidate: string) => boolean): string {
  if (!taken(name)) return name;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${name}-${i}`;
    if (!taken(candidate)) return candidate;
  }
  return `${name}-${Date.now()}`;
}
