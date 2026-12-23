import path from 'node:path';
import type { Session } from '../core/session.js';
import { installedVersion } from '../core/version.js';
import type { RunThereResult } from '../factory/run-there.js';
import { localCaller } from './continue-on-agent.js';
import { ownDevicesPort } from './own-devices.js';
import { runOnCopy } from './place-runs-here.js';
import { machinesOf } from './registry.js';
import type { RunOnPlaceDeps } from './run-on-place.js';
import { taskPlaces } from './task-places.js';

/** run_on_place's deps for this daemon (BLG-1668): the place model, your devices' links, and factory.runThere for a factory. */
export function runOnPlaceDeps(session: Session): RunOnPlaceDeps {
  const local = localCaller(session);
  return {
    places: taskPlaces(session),
    local,
    inCopy: ({ place, remote, wsId, command, opts, oneShot }) => runOnCopy(session, { place, remote, from: machinesOf(session)?.hereName?.() ?? 'another computer', workspaceId: wsId, command, opts, oneShot }),
    link: (id, work, callMs) => {
      const machines = machinesOf(session);
      if (!machines) return Promise.reject(new Error('Running on another computer needs the Beluga app'));
      return ownDevicesPort(machines, { version: installedVersion() }).link!(id, work, callMs ? { callMs } : {});
    },
    factoryRun: async (factoryId, wsId, command, o) => (await local.call('factory.runThere', factoryId, wsId, command, { ...(o.keep ? { keep: true } : {}), ...(o.timeoutSec ? { timeoutSec: o.timeoutSec } : {}), ...(o.artifacts?.length ? { artifacts: o.artifacts } : {}) })) as RunThereResult,
    hereName: () => machinesOf(session)?.hereName?.() ?? 'this computer',
    scratchOf: (wsId) => {
      const ws = session.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId);
      return ws?.path ? path.join(ws.path, '.beluga', 'scratch') : undefined;
    },
  };
}
