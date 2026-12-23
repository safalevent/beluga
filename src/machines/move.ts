import type { WorktreeCheck } from '../core/worktree-move.js';
import type { RunsWith } from '../shared/factory.js';
import { MOVE_WAIT_MS, MoveAsk, type MoveCaller, type MovePlace, sendOver } from './move-plan.js';

/**
 * Continue On (BLG-808): your app moves a worktree between This Mac and your computers, with its
 * branch and its conversation:
 *
 *   check → (its agent at work: its turn ends first) → its project there (Get Ready if missing) →
 *   its branch pushed (or bundled), its changes not committed and its scratch folder carried as they
 *   are (BLG-1413: nothing committed for you), its conversation packed → a worktree there on that
 *   branch with those changes, the conversation handed to its agent with your next message, the .env
 *   asked about as for any new one → the old one archived.
 *
 * What goes with it goes the same way, first: the threads it started, and a chat's other worktrees.
 *
 * Nothing is dropped: until the new one is there the old one is untouched, and a new one whose
 * old one couldn't be archived is archived again. Browser-safe.
 */

export interface ContinueOnInput {
  readonly from: MoveCaller;
  readonly to: MoveCaller;
  readonly workspaceId: string;
  readonly fromPlace: MovePlace;
  readonly toPlace: MovePlace;
  readonly projectThere: (project: WorktreeCheck['project']) => Promise<string>;
  /** This computer's name as the others know it: a place with no id ("This PC") is told to the other computer by it, never as "This PC". */
  readonly hereAs?: string;
  /** Its changes not committed are committed on its branch first (else they go along uncommitted). */
  readonly commit?: boolean;
  /** Wait for its agent's turn to end (else it's asked). */
  readonly wait?: boolean;
  /** Going to a factory (BLG-1536): Open there if picked (else Private), and what it runs with there. */
  readonly arrive?: { readonly access?: 'open' | 'private'; readonly runsWith?: RunsWith };
  readonly onStep?: (words: string) => void;
  /** Its agent is at work and the move waits for its turn (each time it checks). */
  readonly onWaiting?: () => void;
  /**
   * The new one is there, whole, and the old one not archived yet: the screen goes to it now. Shown
   * only after, the old one's page would first fall back to another page (BLG-1726).
   */
  readonly onLanded?: (made: string) => Promise<void> | void;
  readonly waitMs?: number;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const POLL_MS = 3_000;
/** The sidebar's Chats (workspaces/manager.ts CHATS_PROJECT): where a chat with no worktree lands. */
const CHATS = 'chats';

/** → the new worktree's id there. */
export async function continueOn(input: ContinueOnInput): Promise<string> {
  const { from, to, workspaceId: id, fromPlace, toPlace } = input;
  const say = (words: string): void => input.onStep?.(words);
  const told = toldBy(input);
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  say(`Checking it on ${fromPlace.name}…`);
  let check = (await from.call('workspaces.moveCheck', id)) as WorktreeCheck;
  if (check.busy && !input.wait) throw new MoveAsk('running', ['its agent'], `Its agent is at work: continue on ${toPlace.name} once this turn ends?`);
  const until = Date.now() + (input.waitMs ?? MOVE_WAIT_MS);
  while (check.busy) {
    if (Date.now() > until) throw new Error(`Its agent didn’t finish its turn in time: it stays on ${fromPlace.name}`);
    say('Waiting for its agent to finish its turn…');
    input.onWaiting?.();
    await sleep(input.pollMs ?? POLL_MS);
    check = (await from.call('workspaces.moveCheck', id)) as WorktreeCheck;
  }
  // A Plastic task's changes go through its server, so they are checked in first, asked as for git's commit (docs/plastic.md › Sharing).
  if (!check.chat && check.dirty.length && !input.commit && check.project.origin?.startsWith('plastic:')) throw new MoveAsk('checkin', check.dirty, `It has changes not checked in (${check.dirty.join(', ')}). Check them in on ${check.branch}, then continue on ${toPlace.name}?`);
  const landed: string[] = [];
  let made: string;
  try {
    made = await moveOne(input, id, check, say, landed);
  } catch (err) {
    await takeBack(to, landed);
    throw err;
  }
  say(`Archiving it on ${fromPlace.name}…`);
  try {
    await input.onLanded?.(made);
    await from.call('workspaces.moveDone', id, told(toPlace));
  } catch (err) {
    await takeBack(to, landed);
    throw err;
  }
  return made;
}

export interface CopyOverInput extends Pick<ContinueOnInput, 'from' | 'to' | 'workspaceId' | 'fromPlace' | 'toPlace' | 'projectThere' | 'onStep'> {
  /** Whose the original is. */
  readonly of: string;
}

/** A copy of someone else's chat or worktree here (BLG-1768): the original stays there as it is. → the copy's id. */
export async function copyOver({ from, to, workspaceId, fromPlace, toPlace, projectThere, onStep, of }: CopyOverInput): Promise<string> {
  const say = (words: string): void => onStep?.(words);
  say(`Copying it from ${fromPlace.name}…`);
  const packed = (await from.call('workspaces.copyPack', workspaceId)) as { token: string; chunks: number; project: WorktreeCheck['project']; chat?: true };
  const projectId = packed.chat ? CHATS : await projectThere(packed.project);
  await sendOver(from, to, 'workspaces', packed, say, toPlace.name);
  return (await to.call('workspaces.moveLand', packed.token, projectId, fromPlace.name, { copy: { of } })) as string;
}

/** A place's name as the other computer is told it: this computer (no id) goes by its own name, never "This PC". */
const toldBy = (input: ContinueOnInput) => (p: MovePlace): string => (p.id || !input.hereAs ? p.name : input.hereAs);

/** What landed there before the move failed goes to the Archive there, the newest first: it is all still where it was. */
async function takeBack(to: MoveCaller, landed: readonly string[]): Promise<void> {
  for (const id of [...landed].reverse()) await to.call('workspaces.moveUndo', id).catch(() => undefined);
}

/**
 * One conversation there, after the ones that go with it (BLG-1694: its threads, a chat's other
 * worktrees), so it lands with its links to them. `landed` gets every id made there. → its id there.
 */
async function moveOne(input: ContinueOnInput, id: string, check: WorktreeCheck, say: (words: string) => void, landed: string[], ids: Record<string, string> = {}): Promise<string> {
  const { from, to, fromPlace, toPlace } = input;
  const told = toldBy(input);
  const threads: Record<string, string> = {};
  for (const child of check.with ?? []) {
    const its = (await from.call('workspaces.moveCheck', child)) as WorktreeCheck;
    threads[child] = await moveOne(input, child, its, (words) => say(`${its.name}: ${words}`), landed, threads);
  }
  Object.assign(ids, threads);
  // A chat with no worktree (BLG-1616) needs no project there: it lands as a chat.
  if (!check.chat) say(`Finding ${check.project.name} on ${toPlace.name}…`);
  const projectId = check.chat ? CHATS : await input.projectThere(check.project);
  say(check.chat ? 'Sending its conversation…' : `Sending ${check.branch}${check.dirty.length && !input.commit ? ', its changes not committed' : ''} and its conversation…`);
  const packed = (await from.call('workspaces.movePack', id, { ...(input.commit ? { commit: true } : {}), to: told(toPlace) })) as { token: string; chunks: number };
  await sendOver(from, to, 'workspaces', packed, say, toPlace.name);
  say(check.chat ? `Making the chat on ${toPlace.name}…` : `Making the worktree on ${toPlace.name}…`);
  const { access, runsWith } = input.arrive ?? {};
  const opts = { ...(access || runsWith ? input.arrive : {}), ...(Object.keys(threads).length ? { threads } : {}) };
  const made = (await to.call('workspaces.moveLand', packed.token, projectId, told(fromPlace), ...(Object.keys(opts).length ? [opts] : []))) as string;
  landed.push(made);
  return made;
}
