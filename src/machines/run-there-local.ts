import path from 'node:path';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import { worktreeMover } from '../core/worktree-move.js';
import { type RunThereDeps, ShortLived } from '../factory/run-there.js';
import { localCaller } from './continue-on-agent.js';
import { readyThere } from './continue-there.js';
import { execHere } from './exec.js';

/**
 * run_on_place on one of your own computers (BLG-1668): the same short-lived worktree run_there
 * makes on a factory, made here for your other computer (`machines.runThere` over your devices'
 * link): the project got ready, the package landed, the command run, artifacts collected, and the
 * worktree removed unless kept. Leftovers a crash left are on ~/.beluga/run-on-place.json.
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const lists = new WeakMap<Session, ShortLived>();

/** This computer's list of short-lived worktrees made for your other computers. */
export function shortLivedHere(session: Session, home = belugaHome()): ShortLived {
  let list = lists.get(session);
  if (!list) {
    list = new ShortLived(path.join(home, 'run-on-place.json'));
    lists.set(session, list);
  }
  return list;
}

/** Artifacts a run here made, kept until the computer that asked has fetched them (workspaces.moveChunk). */
export function holdArtifacts(session: Session, pkg: unknown): { readonly token: string; readonly chunks: number } {
  if (!session.workspaces) throw new Error('This computer has no worktrees');
  return worktreeMover(session.store, session.workspaces).sendPackage(pkg, 'What the run made');
}

export function localRunThereDeps(session: Session): RunThereDeps {
  const store = session.store;
  return {
    ready: (project) => readyThere(localCaller(session), 'this computer', project, sleep),
    land: (token, projectId, from, made) => (session.workspaces ? worktreeMover(store, session.workspaces).landIn(token, projectId, from, {}, { made }) : Promise.reject(new Error('This computer has no worktrees'))),
    pathOf: (id) => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.path,
    exec: (cwd, command, timeoutSec) => execHere({ command, cwd, ...(timeoutSec ? { timeoutSec } : {}) }, { store }),
    remove: async (id) => {
      if (!(await session.workspaces?.remove(id, { quiet: true }))) throw new Error('not removed yet');
    },
    shortLived: shortLivedHere(session),
    hold: (pkg) => holdArtifacts(session, pkg),
    markKept: (id, why) => session.workspaces?.manager.markKept(id, why),
  };
}
