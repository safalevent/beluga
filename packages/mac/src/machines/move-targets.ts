import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { WorktreeCheck } from '@beluga/core/worktree-move.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { View } from '@beluga/core/store.js';
import type { MovePlace } from '@beluga/machines/move-plan.js';
import { sameRepo } from '@beluga/shared/repo-key.js';
import { useBeluga } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { useMemo } from 'react';
import { useFactories } from '../factory/join/factories.js';
import { type HeldTarget, type MoveTarget, movePlaces } from './move-targets-model.js';
import { onMachine } from './pane-model.js';
import { clientOf, plasticReady, projectReadyOn, reachNow } from './start-there.js';
import { useMachines } from './use-machines.js';

/**
 * Where Move To ▸ can send work from the page you're on (BLG-806, BLG-807): your other computers
 * that can take it now, and This Mac from a computer's page. Each knows its client and finds the
 * work's project there (by origin, else name), getting it ready on a computer that lacks it.
 */

export type { HeldTarget, MoveTarget } from './move-targets-model.js';

export interface MoveTargets {
  /** No computer is paired: there's nowhere to move to. */
  readonly none: boolean;
  /** Where the work is now. */
  readonly from: MovePlace;
  /** That computer's client (the page's). */
  readonly fromClient: SocketClient;
  readonly targets: readonly MoveTarget[];
  /** Your computers that don't answer now: only a started worktree's Runs on offers them (it wakes them on Send). */
  readonly asleep: readonly MoveTarget[];
  /** Your computers on another version: shown, not pickable. */
  readonly held: readonly HeldTarget[];
  /** Wakes a sleeping computer (machines.reach, a few tries) and checks it can run `runtime`; throws the no-answer words. */
  readonly reach: (t: MoveTarget, runtime: string) => Promise<MoveTarget>;
  readonly clientFor: (t: MoveTarget) => Promise<SocketClient>;
  /** The project's id there; `say` hears each step of getting it ready. */
  /** This computer's own name (machines.here), for the other computer's words; undefined from an older daemon. */
  readonly hereAs: () => Promise<string | undefined>;
  readonly projectOn: (t: MoveTarget, client: SocketClient, project: MovedProject, say: (words: string) => void) => Promise<string>;
}

/** A project as the computer it comes from says it (`sent`: it was sent there from one of yours). */
type MovedProject = WorktreeCheck['project'];

/** A project on This Mac: the one that was sent there, the one with the same origin, else the same name. */
export async function projectHere(home: SocketClient, project: MovedProject): Promise<string> {
  if (project.sent) {
    const own = (await home.call('machines.bring.mine', project.sent, project.name).catch(() => null)) as string | null;
    if (own) return own;
  }
  const mine = home.store.getState().projects.filter((p) => p.root && !p.error);
  if (project.origin) {
    for (const p of mine) {
      const origin = (await home.call('projects.origin', p.id).catch(() => null)) as string | null;
      if (origin && sameRepo(origin, project.origin)) return p.id;
    }
  }
  // Sent from a computer with no such project: one that only has its name is another project.
  const named = project.sent ? undefined : mine.find((p) => p.name === project.name);
  if (named) return named.id;
  throw new Error(`${upFirst(thisComputer())} doesn’t have ${project.name}: add it, then move it again`);
}

/**
 * The window goes to where work landed. Through the app's own screen, never the page's: on a
 * computer's page the page's actions are that computer's, and would open This Mac's work there.
 */
export function openMoved(home: SocketClient, machine: string | undefined, page: View): void {
  if (!machine && page.kind === 'workspace') void home.call('workspaces.load', page.id).catch(() => undefined);
  home.store.dispatch({ type: 'view', view: machine ? onMachine(machine, page) : page });
}

/**
 * Shows work that just landed, its conversation loaded first, so its page never opens empty
 * (continueOn's onLanded). `back`: the old page again, when the move didn't finish after all.
 */
export function landing(home: SocketClient, to: { readonly client: SocketClient; readonly machine?: string }, from: { readonly id: string; readonly machine?: string }): { readonly onLanded: (made: string) => Promise<void>; readonly back: () => void } {
  const page = (id: string): View => ({ kind: 'workspace', id, tab: 'chat' });
  let shown = false;
  return {
    onLanded: async (made) => {
      await to.client.call('workspaces.load', made).catch(() => undefined);
      shown = true;
      openMoved(home, to.machine, page(made));
    },
    back: () => {
      if (shown) openMoved(home, from.machine, page(from.id));
    },
  };
}

export function useMoveTargets(): MoveTargets {
  const { home, client, machine, ui } = useBeluga();
  const machines = useMachines(home);
  const factories = useFactories();
  const hereName = upFirst(thisComputer());
  // Your computers and the factories you're in: a member's factory isn't one of their computers.
  const p = useMemo(() => movePlaces(machines, factories, machine, hereName), [machines, factories, machine, hereName]);
  const at = (m: MachineView): MoveTarget => ({ place: { id: m.id, name: m.name }, machine: m });
  return {
    none: p.none,
    from: p.from,
    fromClient: client,
    targets: p.targets,
    asleep: p.asleep,
    held: p.held,
    reach: async (t, runtime) => (t.machine && t.asleep ? at(await reachNow(home, t.machine, runtime)) : t),
    hereAs: async () => ((await home.call('machines.here').catch(() => null)) as { name?: string } | null)?.name,
    clientFor: async (t) => (t.machine ? clientOf(t.machine, { home, windowUi: ui.windowStore }) : home),
    projectOn: async (t, to, project, say) => {
      if (!t.machine) return projectHere(home, project);
      // A Plastic project: made there on the branch it's on where it comes from, code only when it is there.
      const from = project.origin?.startsWith('plastic:') ? client.store.getState().projects.find((p) => p.name === project.name && p.root) : undefined;
      const plastic = from ? await plasticReady(client, from.id) : undefined;
      return projectReadyOn(to, t.machine, { ...project, ...(plastic ? { plastic } : {}) }, () => say(`Getting ${project.name} ready on ${t.place.name}…`));
    },
  };
}
