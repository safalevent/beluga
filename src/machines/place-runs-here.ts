import path from 'node:path';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import { installedVersion } from '../core/version.js';
import { type WorktreeCheck, worktreeMover } from '../core/worktree-move.js';
import { deviceId } from '../companion/devices.js';
import type { RunThereResult } from '../factory/run-there.js';
import { localCaller } from './continue-on-agent.js';
import type { MoveCaller } from './move-plan.js';
import { ownDevicesPort } from './own-devices.js';
import { PlaceRuns, type RunOpts, copyCallMs, copyable, runInCopy } from './place-runs.js';
import { machinesOf } from './registry.js';

/** This daemon's runs on other places (place-runs.ts), with its worktrees and links. */

const all = new WeakMap<object, PlaceRuns>();

/** One call on one of your computers, or a factory you're in, as you. */
async function callPlace(session: Session, placeId: string, method: string, args: readonly unknown[]): Promise<unknown> {
  const machines = machinesOf(session);
  if (!machines) throw new Error('Running on another computer needs the Beluga app');
  if (machines.factories().some((r) => deviceId(r.cert) === placeId)) return machines.callFactory(placeId, method, args, copyCallMs(method));
  return ownDevicesPort(machines, { version: installedVersion() }).link!(placeId, (remote) => remote.call(method, ...args));
}

export function placeRunsOf(session: Session, opts: { readonly home?: string; readonly log?: (line: string) => void } = {}): PlaceRuns {
  let runs = all.get(session);
  if (!runs) {
    runs = new PlaceRuns({ file: path.join(opts.home ?? belugaHome(), 'place-runs.json'), store: session.store, callPlace: (id, method, args) => callPlace(session, id, method, args), ...(opts.log ? { log: opts.log } : {}) });
    all.set(session, runs);
  }
  return runs;
}

/** Follow the worktrees here: a copy goes with the one it was made from. → stop. */
export function watchPlaceRuns(session: Session, opts: { readonly home?: string; readonly log?: (line: string) => void } = {}): () => void {
  const runs = placeRunsOf(session, opts);
  return (
    session.workspaces?.onWorktree((e) => {
      if (e.kind === 'archived' || e.kind === 'removed') void runs.gone(e.id);
      else if (e.kind === 'restored') runs.back(e.id);
    }) ?? (() => undefined)
  );
}

export interface RunAsk {
  readonly place: { readonly id: string; readonly name: string };
  readonly remote: MoveCaller;
  /** This computer, as the place names it. */
  readonly from: string;
  readonly workspaceId: string;
  readonly command: string;
  readonly opts: RunOpts;
  /** The way without a copy that stays: a chat with no worktree, a Plastic task, an older Beluga there. */
  readonly oneShot: () => Promise<RunThereResult>;
}

/** Run a worktree's command on a place, in the copy it has there when it can have one. */
export function runOnCopy(session: Session, ask: RunAsk): Promise<RunThereResult> {
  const ctl = session.workspaces;
  const ws = ctl?.manager.find(ask.workspaceId);
  if (!ctl || !ws) return ask.oneShot();
  const tree = ws.kind === 'chat' ? ctl.manager.primaryOf(ws) : ws;
  const local = localCaller(session);
  return placeRunsOf(session).track(ask.place, { id: ws.id, name: ws.name }, tree?.id ?? ws.id, ask.command, async () => {
    if (!tree || tree.plasticTask) return ask.oneShot();
    const check = (await local.call('workspaces.moveCheck', ws.id)) as WorktreeCheck;
    if (!copyable(check)) return ask.oneShot();
    const mover = worktreeMover(session.store, ctl);
    const done = await runInCopy({ local, remote: ask.remote, placeName: ask.place.name, from: ask.from, wanted: () => placeRunsOf(session).has(ask.place.id, tree.id), sendPackage: (pkg) => mover.sendPackage(pkg, 'This worktree'), allowsSetup: (command) => session.workbench?.allowsSetup(tree.projectId, command) ?? false }, tree, { name: check.project.name, origin: check.project.origin }, ask.command, ask.opts);
    return done ?? ask.oneShot();
  });
}
