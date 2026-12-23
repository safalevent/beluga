import type { PlacesBridge } from '../agent/continue-on-tools.js';
import type { Session } from '../core/session.js';
import { continueOnMembers, memberComputersOf } from '../core/user-computer.js';
import { installedVersion } from '../core/version.js';
import { type FactoryView, type RunsWith, runsNow } from '../shared/factory.js';
import { continueThere } from './continue-there.js';
import type { MoveCaller } from './move-plan.js';
import { ownDevicesPort } from './own-devices.js';
import { elsewhere } from '../shared/places.js';
import { machinesOf } from './registry.js';
import type { RunThereResult } from '../factory/run-there.js';
import { olderThere, runThereWords } from '../factory/run-there-here.js';
import { ranWords, runOnPlace } from './run-on-place.js';
import { runOnPlaceDeps } from './run-on-place-deps.js';

/**
 * continue_on for a chat's own agent (BLG-1536): "move this to build-box and keep working there".
 * The move starts now and waits for this turn to end, as the chip's does; its outcome is said in
 * the chat. To a factory it goes Private (or Open when asked), with your default Runs With there.
 */

const WS = 'ws:';

/** What new work on a factory runs with by default: your own sign-in there, else its own first runner. */
export function defaultRunsWithOn(factory: Pick<FactoryView, 'you' | 'runners'> | undefined): RunsWith | undefined {
  if (!factory) return undefined;
  const mine = factory.you.signIns[0];
  if (mine) return { kind: 'mine', agent: mine };
  const own = factory.runners.find((r) => (r.kind === 'local' ? runsNow(r) : r.kind !== 'github'));
  if (!own) return undefined;
  return own.kind === 'local' ? { kind: 'local', endpoint: own.endpoint, model: own.model } : { kind: 'factory', id: own.id };
}

/** This daemon, called the way a screen calls it (its own checks and handlers). */
export function localCaller(session: Session): MoveCaller {
  return {
    call: async (method, ...args) => {
      const { dispatchCall } = await import('../daemon/dispatch.js');
      const out = await dispatchCall(session, 'agent-continue-on', method, args);
      if (!out.ok) throw new Error(out.error);
      return out.value;
    },
  };
}

export function placesBridge(session: Session, channel?: string): PlacesBridge {
  return {
    runThere: async (computer, command, opts) => {
      const at = channel ?? session.host.currentChannel;
      if (!at.startsWith(WS)) throw new Error('run_there runs a worktree’s command: this chat has no worktree.');
      const factories = session.store.getState().factories ?? [];
      const wanted = computer.trim().toLowerCase();
      const factory = factories.find((f) => f.name.toLowerCase() === wanted) ?? factories.find((f) => f.name.toLowerCase().startsWith(wanted));
      if (!factory) throw new Error(`You aren’t in a factory called ${computer}.${factories.length ? ` Yours: ${factories.map((f) => f.name).join(', ')}.` : ''} run_there runs on a factory; run_on_place runs on your computers too.`);
      const reply = (await localCaller(session).call('factory.runThere', factory.id, at.slice(WS.length), command, { ...(opts.keep ? { keep: true } : {}), ...(opts.timeoutSec ? { timeoutSec: opts.timeoutSec } : {}) }).catch((err: unknown) => Promise.reject(olderThere(err, factory.name, 'factory')))) as RunThereResult;
      return runThereWords(factory.name, command, reply);
    },
    runOnPlace: async (place, command, opts) => {
      const at = channel ?? session.host.currentChannel;
      if (!at.startsWith(WS)) throw new Error('run_on_place runs a worktree’s command: this chat has no worktree.');
      const wsId = at.slice(WS.length);
      const ran = await runOnPlace(runOnPlaceDeps(session), place, wsId, command, opts);
      return ranWords(ran, command, session.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId)?.path);
    },
    continueOn: (computer, opts) => {
      const at = channel ?? session.host.currentChannel;
      if (!at.startsWith(WS)) throw new Error('Only a worktree’s chat continues on another computer. Start a worktree for this work first.');
      // On a factory: the user's own computers, which take the chat themselves.
      const theirs = memberComputersOf(session, at);
      const named = computer.trim().toLowerCase();
      const mine = theirs.find((n) => n.toLowerCase() === named) ?? theirs.find((n) => n.toLowerCase().startsWith(named));
      if (mine) return continueOnMembers(session, at, mine);
      const machines = machinesOf(session);
      if (!machines) throw new Error('Moving to another computer needs the Beluga app.');
      const port = ownDevicesPort(machines, { version: installedVersion() });
      // The place model (BLG-1637): your computers and the factories you're in, a factory listed even with no computer of your own.
      const places = elsewhere(machines.places());
      const wanted = named;
      const place = places.find((p) => p.name.toLowerCase() === wanted) ?? places.find((p) => p.name.toLowerCase().startsWith(wanted));
      if (!place) throw new Error(`None of your computers or factories is called ${computer}.${places.length || theirs.length ? ` Yours: ${[...theirs, ...places.map((p) => p.name)].join(', ')}.` : ' Add one in Settings › Your Computers.'}`);
      const own = port.list().find((d) => d.id === place.id);
      if (own?.cannot) throw new Error(own.cannot);
      if (!own && !place.online) throw new Error(`${place.name} is offline now. Try again when it’s back.`);
      const device = { id: place.id, name: place.name };
      const factory = place.factoryId ? session.store.getState().factories?.find((f) => f.id === place.factoryId) : undefined;
      const runsWith = defaultRunsWithOn(factory);
      const arrive = factory ? { access: opts.open ? ('open' as const) : ('private' as const), ...(runsWith ? { runsWith } : {}) } : undefined;
      const say = (text: string, level: 'info' | 'warn'): void => session.store.dispatch({ type: 'system', text, channel: at, level });
      const from = machines.hereName?.() ?? 'this computer';
      void port
        .link!(device.id, (remote) => continueThere({ local: localCaller(session), remote, workspaceId: at.slice(WS.length), fromName: from, toName: device.name, ...(arrive ? { arrive } : {}) }))
        .then(
          () => say(`Continued on ${device.name}, with its branch, changes not committed and this conversation.`, 'info'),
          (err: unknown) => say(`Couldn’t continue on ${device.name}: ${err instanceof Error ? err.message : String(err)}. It stays here as it was.`, 'warn'),
        );
      const where = factory ? ` It arrives ${opts.open ? 'for everyone on the factory to see and edit' : 'private (only your user, whom they let in and the factory’s admins see it; they can change that above the chat)'}, as your user’s.` : '';
      return `It moves to ${device.name} when this turn ends, with its branch, changes not committed and this conversation.${where} Finish your reply now; the conversation goes on there.`;
    },
  };
}
