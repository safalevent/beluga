import type { ChatTools } from '../../agent/types.js';
import type { DeleteLoss, Workspace } from '../../workspaces/types.js';
import type { DomainState } from '../store.js';
import { familyIds } from '../threads/family.js';
import { workspaceIdOf } from './own-ref.js';
import { resolveChat } from './resolve.js';

/**
 * Archive, restore and delete any chat or worktree of yours, as the app does: also one that the board,
 * a plan or a person started, which thread_archive and thread_delete do not reach (they stay under
 * their own chat). Given to the same runs as the rest of self-control.ts.
 */

const WS = 'ws:';

/** The app's own methods for these: a factory's owner rule is asked about them (factory/member-coverage.ts). */
export type PutAwayMethod = 'workspaces.archive' | 'workspaces.restore' | 'workspaces.remove';

export interface PutAwayDeps {
  /** What this run may see: a chat that isn't in it reads as one that does not exist. */
  readonly state: () => DomainState;
  /** All of it, for what would go along with a chat (default: `state`). */
  readonly whole?: () => DomainState;
  readonly selfId: () => string;
  /** Archive as the app does, its threads with it. → whether it went. */
  readonly archive: (id: string) => Promise<boolean>;
  /** Bring it back; `failed` says why it stays archived. */
  readonly restore: (id: string, failed: (why: string) => void) => Promise<void>;
  /** Delete for good, its threads with it; `told`: the threads whose work may go. → whether it went. */
  readonly remove: (id: string, told: readonly string[]) => Promise<boolean>;
  readonly deleteLoss: (id: string) => Promise<DeleteLoss>;
  /** On a factory: why the member this run works for may not do that to this item. Read again at each call. */
  readonly refuses?: (method: PutAwayMethod | 'workspaces.rename', id: string) => string | undefined;
}

export type PutAway = Required<Pick<ChatTools, 'archive' | 'restore' | 'remove'>>;

/** The tools of one run in `here`. */
export function putAwayFor(here: string, deps: PutAwayDeps): PutAway {
  return {
    archive: async (ref, opts) => {
      const { ws, under } = target(deps, 'workspaces.archive', ref, false);
      if (ws.archived) return `"${ws.name}" is archived already.`;
      refuseOwn(here, ws, under, 'archive');
      refuseWorking(deps, ws, opts.stop);
      if (!(await deps.archive(ws.id))) throw new Error(`Beluga could not archive "${ws.name}". It is still there.`);
      return `Archived "${ws.name}"${withThreads(under)}. Its branch, chat and uncommitted work are kept. restore_chat brings it back.`;
    },
    restore: async (ref) => {
      const { ws } = target(deps, 'workspaces.restore', ref, true);
      if (!ws.archived) return `"${ws.name}" is not archived.`;
      let why: string | undefined;
      await deps.restore(ws.id, (w) => (why = w));
      if (find(deps, ws.id)?.archived) throw new Error(`Beluga could not restore "${ws.name}": ${why ?? 'it is still archived.'}`);
      return `Restored "${ws.name}", with the threads that were archived with it.`;
    },
    remove: async (ref, opts) => {
      const { ws, under } = target(deps, 'workspaces.remove', ref, false);
      refuseOwn(here, ws, under, 'delete');
      refuseWorking(deps, ws, opts.stop);
      if (!opts.discard) await refuseLoss(deps, [ws, ...under]);
      if (!(await deps.remove(ws.id, opts.discard ? under.map((w) => w.id) : []))) throw new Error(`Beluga could not delete "${ws.name}". It is still there. Archive it instead.`);
      return `Deleted "${ws.name}"${withThreads(under)} for good.`;
    },
  };
}

/** A thread under it that this run can't see would go too: refused, and not named. */
export const hiddenGoes = (name: string): string => `Beluga cannot do that to "${name}" from a chat. The user can do it in the app.`;

const find = (deps: PutAwayDeps, id: string): Workspace | undefined => deps.state().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);

const withThreads = (under: readonly Workspace[]): string => (under.length ? ` and the ${under.length === 1 ? 'thread' : `${under.length} threads`} under it` : '');

/** The chat or worktree `ref` names, with what goes with it; refused when this run may not touch one of them. */
function target(deps: PutAwayDeps, method: PutAwayMethod, ref: string, archived: boolean): { readonly ws: Workspace; readonly under: readonly Workspace[] } {
  const state = deps.state();
  const all = state.projects.flatMap((p) => p.workspaces);
  const id = workspaceIdOf(state, deps.selfId(), ref, (w) => w.kind !== 'main' && Boolean(w.archived) === archived);
  const ws = id ? all.find((w) => w.id === id) : undefined;
  if (!ws) throw new Error(`There is no chat or worktree of the user on this computer called "${ref}", or more than one has that name. list_chats finds the ref.`);
  if (ws.kind === 'main') throw new Error(`"${ws.name}" is a main folder. It cannot be archived or deleted.`);
  const ids = new Set(familyIds((deps.whole ?? deps.state)().projects.flatMap((p) => p.workspaces), ws.id));
  if ([...ids].some((x) => !all.some((w) => w.id === x))) throw new Error(hiddenGoes(ws.name));
  const under = all.filter((w) => ids.has(w.id) && (method === 'workspaces.remove' || !w.archived));
  for (const w of [ws, ...under]) {
    const why = deps.refuses?.(method, w.id);
    if (why) throw new Error(why);
  }
  return { ws, under };
}

/** It would stop this run in the middle of its turn. */
function refuseOwn(here: string, ws: Workspace, under: readonly Workspace[], what: 'archive' | 'delete'): void {
  if (![ws, ...under].some((w) => `${WS}${w.id}` === here)) return;
  throw new Error(`This run works in "${ws.name}" or under it, so it cannot ${what} it: that would stop this turn. The user can ${what} it in the app, or ask from another chat. settle_chat settles this chat when the turn ends.`);
}

function refuseWorking(deps: PutAwayDeps, ws: Workspace, stop: boolean | undefined): void {
  if (stop || resolveChat(deps.state(), { owner: deps.selfId(), channel: `${WS}${ws.id}` }).state !== 'working') return;
  throw new Error(`An agent still works in "${ws.name}" or in a thread under it. Beluga did nothing. Wait for it, or call again with stop: true when the user wants it stopped.`);
}

/** Refuses a delete that would lose work, or whose work Beluga cannot check. */
async function refuseLoss(deps: PutAwayDeps, going: readonly Workspace[]): Promise<void> {
  const losses = await Promise.all(
    going
      .filter((w) => w.kind === 'worktree')
      .map(async (w) => {
        const loss = await deps.deleteLoss(w.id).catch(() => undefined);
        if (!loss) return `"${w.name}" has work Beluga could not check`;
        const what = [loss.files ? `${loss.files} uncommitted file${loss.files === 1 ? '' : 's'}` : '', loss.unpushed ? `${loss.unpushed} commit${loss.unpushed === 1 ? '' : 's'} pushed nowhere` : ''].filter(Boolean);
        return what.length ? `"${w.name}" has ${what.join(' and ')}` : undefined;
      }),
  );
  const said = losses.filter((l) => l !== undefined);
  if (said.length) throw new Error(`${said.join('; ')}. A delete would lose that, so Beluga deleted nothing. Archive it instead (nothing is lost), merge it first, or call again with discard: true when the user said to lose that work.`);
}
