import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentAsker, currentMaker } from '../core/client-context.js';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import { worktreeMover } from '../core/worktree-move.js';
import type { RunThereResult } from '../factory/run-there.js';
import { type CopyReady, type CopyReadyAsk, type CopyRunAsk, type CopyRunResult, WarmCopies } from '../factory/warm-copies.js';
import { askedByOf } from '../shared/asked-by.js';
import { tryGit } from '../workspaces/git.js';
import { within } from '../workspaces/bounded-run.js';
import { closeLeftovers } from '../workspaces/leftovers.js';
import { CLOSE_LEFTOVERS_MS } from '../workspaces/manager.js';
import { KEPT_ASKED } from '../workspaces/put-away.js';
import type { Workspace } from '../workspaces/types.js';
import { localCaller } from './continue-on-agent.js';
import { readyThere } from './continue-there.js';
import { type Readying, readyingOf } from './ready.js';
import { machinesOf } from './registry.js';
import { COPY_MAX_SECONDS, execHere } from './exec.js';
import { holdArtifacts } from './run-there-local.js';

/**
 * This computer's (or factory's) warm copies (factory/warm-copies.ts), with the daemon's worktrees.
 * Whose a copy is comes from the link's certificate: a member of the factory, or a device of yours.
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const all = new WeakMap<object, WarmCopies>();

function workspacesOf(session: Session): Workspace[] {
  return session.store.getState().projects.flatMap((p) => p.workspaces);
}

/** A copy goes with its own branch only: one a command there checked out (main) is the project's. */
async function removeCopy(session: Session, id: string, branch: string): Promise<void> {
  const ctl = session.workspaces;
  const at = ctl?.manager.find(id);
  if (at && existsSync(at.path)) await tryGit(at.path, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  await ctl?.refresh();
  const now = ctl?.manager.find(id);
  if (now?.branch && now.branch !== branch) throw new Error(`it is on ${now.branch}, not on its own branch`);
  await removeHere(session, id);
}

/** Deleted for good; one that is gone already is fine. */
async function removeHere(session: Session, id: string): Promise<void> {
  const ctl = session.workspaces;
  if (!ctl) throw new Error('This computer has no worktrees');
  if (!ctl.manager.find(id)) return;
  if (!(await ctl.remove(id, { quiet: true }))) throw new Error('not removed yet');
}

export function warmCopiesOf(session: Session, opts: { readonly home?: string; readonly log?: (line: string) => void } = {}): WarmCopies {
  const known = all.get(session);
  if (known) return known;
  const store = session.store;
  const ctl = () => {
    if (!session.workspaces) throw new Error('This computer has no worktrees');
    return session.workspaces;
  };
  const made = new WarmCopies({
    file: path.join(opts.home ?? belugaHome(), 'run-copies.json'),
    ready: (project) => readyThere(localCaller(session), 'that computer', project, sleep),
    here: async (origin) => (await readying(session).here(origin))?.id,
    rootOf: (projectId) => store.getState().projects.find((p) => p.id === projectId)?.root,
    create: async (projectId, name, branch, from) => {
      const asker = currentMaker();
      const ws = await ctl().manager.createWorktreeOn(projectId, name, branch, { runCopy: { from, branch }, ...(asker ? { askedBy: asker } : {}) });
      await ctl().refresh();
      return ws.id;
    },
    pathOf: (id) => {
      const ws = session.workspaces?.manager.find(id);
      return ws && !ws.archived ? ws.path : undefined;
    },
    hold: (pkg) => holdArtifacts(session, pkg),
    take: (token) => worktreeMover(store, ctl()).takePackage(token),
    exec: (cwd, command, timeoutSec, signal) => execHere({ command, cwd, ...(timeoutSec ? { timeoutSec } : {}) }, { store, maxSeconds: COPY_MAX_SECONDS, signal }),
    stopLeft: (dir) => within<unknown>(closeLeftovers(dir), CLOSE_LEFTOVERS_MS, () => undefined),
    remove: (id, branch) => removeCopy(session, id, branch),
    taken: (id) => {
      const ws = session.workspaces?.manager.find(id);
      return Boolean(ws && (ws.archived || ws.stay || ws.kept || ws.sessionId));
    },
    letGo: (id) => session.workspaces?.manager.notRunCopy(id),
    markKept: (id, why) => ctl().manager.markKept(id, why),
    marked: () => workspacesOf(session).flatMap((w) => (w.runCopy ? [{ id: w.id, branch: w.runCopy.branch }] : [])),
    ...(opts.log ? { log: opts.log } : {}),
  });
  all.set(session, made);
  return made;
}

/** Commands running in copies here now (none before the first ask). */
export const copiesAtWork = (session: object): number => all.get(session)?.busy ?? 0;

const owner = (): string => {
  const by = currentAsker();
  return by ? `${by.kind}:${by.id}` : 'here';
};

const readying = (session: Session): Readying => readyingOf(session, () => machinesOf(session)?.hereName() ?? os.hostname());

export async function copyReady(session: Session, ask: CopyReadyAsk): Promise<CopyReady> {
  readying(session).expectSay(ask.project.origin);
  const there = await warmCopiesOf(session).ready(owner(), ask).finally(() => readying(session).expectSay(ask.project.origin, true));
  const setup = readying(session).setupHeldAt(ask.project.origin);
  return { ...there, ...(setup ? { setup } : {}) };
}

export async function copyRun(session: Session, ask: CopyRunAsk): Promise<CopyRunResult & Pick<RunThereResult, 'setup'>> {
  const ran = await warmCopiesOf(session).run(owner(), ask);
  const setup = readying(session).setupHeldAt(ask.project.origin);
  return { ...ran, ...(setup ? { setup: { command: setup.command, ...(setup.why ? { why: setup.why } : {}) } } : {}) };
}

/** The asker's own copies of one worktree. `id`: a kept one made the one-shot way (run-there.ts) too, when it is theirs. */
export async function copyRemove(session: Session, ask: { readonly source: string; readonly id?: string; readonly kept?: boolean }): Promise<number> {
  const went = await warmCopiesOf(session).remove(owner(), ask.source, { ...(ask.id ? { id: ask.id } : {}), ...(ask.kept ? { kept: true } : {}) });
  if (went || !ask.id || !ask.kept) return went;
  const ws = session.workspaces?.manager.find(ask.id);
  const by = currentAsker();
  const whose = askedByOf(ws?.askedBy);
  if (!ws || ws.kept?.why !== KEPT_ASKED || !by || whose?.id !== by.id || whose.kind !== by.kind) return 0;
  await removeHere(session, ws.id);
  return 1;
}
