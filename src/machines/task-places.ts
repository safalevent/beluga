import type { TaskPlace, TaskPlaces } from '../core/board/task-places.js';
import { runsWithOptions } from '../core/run-settings.js';
import type { Session } from '../core/session.js';
import { installedVersion } from '../core/version.js';
import { type FactoryView, type RunsWith, runsNow } from '../shared/factory.js';
import { type Place, elsewhere } from '../shared/places.js';
import { tryGit } from '../workspaces/git.js';
import { defaultRunsWithOn, localCaller } from './continue-on-agent.js';
import { continueHere, continueThere, readyThere } from './continue-there.js';
import type { MoveCaller } from './move-plan.js';
import { ownDevicesPort } from './own-devices.js';
import { machinesOf } from './registry.js';

/**
 * The daemon's TaskPlaces (BLG-1666): a board task started on one of your computers or a factory
 * you're in the way a chat starts there (its project found by origin or made ready, a worktree made
 * there with the brief first), and moved there and back with Continue On's move.
 */

export interface TaskPlacesDeps {
  /** Every place elsewhere (the place model). */
  readonly places: () => readonly Place[];
  readonly factories: () => readonly FactoryView[];
  /** A link to that place's daemon for `work`. */
  readonly link: <T>(placeId: string, work: (remote: MoveCaller) => Promise<T>) => Promise<T>;
  /** This daemon, called as a screen would. */
  readonly local: MoveCaller;
  /** A project here: its name and git origin. */
  readonly project: (id: string) => Promise<{ readonly name: string; readonly origin?: string } | undefined>;
  readonly hereName: () => string;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollMs?: number;
}

const asTaskPlace = (p: Place): TaskPlace => ({ id: p.id, name: p.name, kind: p.kind === 'factory' ? 'factory' : 'computer', online: p.online, ...(p.factoryId ? { factoryId: p.factoryId } : {}) });

export function taskPlacesWith(d: TaskPlacesDeps): TaskPlaces {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const factoryOf = (place: TaskPlace): FactoryView | undefined => (place.factoryId ? d.factories().find((f) => f.id === place.factoryId) : undefined);
  const locals = (place: TaskPlace): FactoryView['runners'] => (factoryOf(place)?.runners ?? []).filter((r) => r.kind === 'local');
  return {
    resolve: (want) => {
      const w = want.trim().toLowerCase();
      if (!w || w === 'here') return 'here';
      const all = d.places();
      const p = all.find((x) => x.id === want || x.factoryId === want) ?? all.find((x) => x.name.toLowerCase() === w) ?? all.find((x) => x.name.toLowerCase().startsWith(w));
      return p ? asTaskPlace(p) : undefined;
    },
    names: () => ['here', ...d.places().map((p) => p.name)],
    models: (place) => locals(place).filter(runsNow).map((r) => r.model),
    defaultRunsWith: (place, model) => {
      const f = factoryOf(place);
      const local = model ? locals(place).find((r) => r.kind === 'local' && r.model === model) : undefined;
      if (local?.kind === 'local') return { kind: 'local', endpoint: local.endpoint, model: local.model };
      return defaultRunsWithOn(f);
    },
    runsWithChoices: (place) => {
      const f = factoryOf(place);
      // Your own sign-in only where you signed in: the factory has no other to use.
      return f ? runsWithOptions(f.runners).filter(({ runsWith: r }) => r.kind !== 'mine' || f.you.signIns.includes(r.agent)) : [];
    },
    start: async (place, req) => {
      const project = await d.project(req.project);
      if (!project) throw new Error('Its project isn’t on this computer');
      return d.link(place.id, async (remote) => {
        const there = await readyThere(remote, place.name, project, sleep, d.pollMs);
        const opts = { name: req.name, ...(req.agent ? { agent: req.agent } : {}), ...(req.runsWith ? { runsWith: req.runsWith } : {}) };
        const id = (await remote.call('workspaces.startWorktree', there, req.prompt, opts)) as string | undefined;
        if (!id) throw new Error(`The worktree wasn’t made on ${place.name}`);
        return id;
      });
    },
    moveThere: (place, worktree, runsWith?: RunsWith) =>
      d.link(place.id, (remote) =>
        continueThere({ local: d.local, remote, workspaceId: worktree, fromName: d.hereName(), toName: place.name, ...(place.kind === 'factory' ? { arrive: { access: 'private' as const, ...(runsWith ? { runsWith } : {}) } } : {}), sleep, ...(d.pollMs ? { pollMs: d.pollMs } : {}) }),
      ),
    turn: (place, worktree) => d.link(place.id, async (remote) => (await remote.call('threads.turn', worktree)) as Awaited<ReturnType<NonNullable<TaskPlaces['turn']>>>),
    stopRun: (place, worktree) => d.link(place.id, async (remote) => void (await remote.call('host.stopRun', `ws:${worktree}`))),
    moveHere: (place, worktree) => d.link(place.id, (remote) => continueHere({ local: d.local, remote, workspaceId: worktree, thereName: place.name, hereName: d.hereName(), sleep, ...(d.pollMs ? { pollMs: d.pollMs } : {}) })),
  };
}

/** The real one: this daemon's machines and factories, over Continue On's links. */
export function taskPlaces(session: Session): TaskPlaces {
  const machines = () => {
    const m = machinesOf(session);
    if (!m) throw new Error('Starting a task on another computer or a factory needs the Beluga app');
    return m;
  };
  return taskPlacesWith({
    places: () => elsewhere(machinesOf(session)?.places() ?? []),
    factories: () => session.store.getState().factories ?? [],
    link: (id, work) => ownDevicesPort(machines(), { version: installedVersion() }).link!(id, work),
    local: localCaller(session),
    project: async (id) => {
      const p = session.store.getState().projects.find((x) => x.id === id && x.root);
      if (!p?.root) return undefined;
      const origin = (await tryGit(p.root, ['remote', 'get-url', 'origin']))?.trim();
      return { name: p.name, ...(origin ? { origin } : {}) };
    },
    hereName: () => machinesOf(session)?.hereName?.() ?? 'this computer',
  });
}
