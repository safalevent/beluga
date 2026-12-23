import type { RunSettingsBridge } from '../agent/run-settings-tools.js';
import { factoryExtensionOf } from '../factory/host.js';
import { turnByOf } from '../factory/turns.js';
import type { MachineView } from '../machines/machines.js';
import { deviceOf } from '../machines/own-devices.js';
import { machinesOf } from '../machines/registry.js';
import { elsewhere, type Place } from '../shared/places.js';
import { AGENTS, type FactoryView, type Runner, type RunsWith, notRunningWhy } from '../shared/factory.js';
import type { Session } from './session.js';
import { memberComputersOf } from './user-computer.js';

/**
 * The run-settings tools' side in the daemon (BLG-1571): the same changes the composer's pickers
 * make. The model through the workbench (this conversation, from its next message); on a factory,
 * Runs With through the factory's own record (factory/runs-here.ts), never another member's sign-in.
 */

const WS = 'ws:';

/** A Runs With choice as the tools name it: its key, and what it is. */
export interface RunsWithOption {
  readonly key: string;
  readonly label: string;
  readonly runsWith: RunsWith;
  /** Why it can't run now. */
  readonly cannot?: string;
}

const AGENT_WORDS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

/** The Runs With choices on a factory: the owner's own sign-ins, and the factory's own runners (never its GitHub, never a member's). */
export function runsWithOptions(runners: readonly Runner[]): RunsWithOption[] {
  const mine = AGENTS.map((agent): RunsWithOption => ({ key: `mine:${agent}`, label: `Your own ${AGENT_WORDS[agent]} sign-in there`, runsWith: { kind: 'mine', agent } }));
  const own = runners.flatMap((r): RunsWithOption[] => {
    if (r.kind === 'github') return [];
    if (r.kind === 'local') {
      const cannot = notRunningWhy(r, 'this factory');
      return [{ key: `local:${r.endpoint}:${r.model}`, label: r.label, runsWith: { kind: 'local', endpoint: r.endpoint, model: r.model }, ...(cannot ? { cannot } : {}) }];
    }
    return [{ key: `factory:${r.id}`, label: r.label, runsWith: { kind: 'factory', id: r.id } }];
  });
  return [...mine, ...own];
}

/** A choice's key → what it runs with; one that isn't a choice here (another member's sign-in, a typo) is refused. */
export function pickRunsWith(key: string, runners: readonly Runner[]): RunsWithOption {
  const found = runsWithOptions(runners).find((o) => o.key === key);
  if (!found) throw new Error('That isn’t one of the choices here: only your own sign-in, the factory’s own subscriptions and keys, and its local models. Another member’s sign-in runs only their work. Read run_options for the choices.');
  if (found.cannot) throw new Error(`${found.label} can’t run: ${found.cannot}.`);
  return found;
}

/** A place as the agent reads it: what it is, its state, and why it can't take work, if it can't. */
export interface PlaceOption {
  readonly name: string;
  readonly kind: 'computer' | 'factory';
  readonly state: 'online' | 'reconnecting' | 'offline';
  readonly beluga?: string;
  readonly cannot?: string;
}

/** The place model (BLG-1637) as run_options lists it: your computers and the factories you're in, offline ones too. */
export function placeOptions(places: readonly Place[], machines: readonly MachineView[], factories: readonly Pick<FactoryView, 'id' | 'version' | 'reconnecting'>[]): PlaceOption[] {
  return elsewhere(places).map((p): PlaceOption => {
    const factory = p.factoryId ? factories.find((f) => f.id === p.factoryId) : undefined;
    const machine = machines.find((m) => m.id === p.id);
    const device = machine && !p.factoryId ? deviceOf(machine) : undefined;
    const beluga = factory?.version || device?.beluga;
    return {
      name: p.name,
      kind: p.kind === 'factory' ? 'factory' : 'computer',
      state: p.online ? 'online' : factory?.reconnecting ? 'reconnecting' : 'offline',
      ...(beluga ? { beluga } : {}),
      ...(device?.cannot ? { cannot: device.cannot } : {}),
    };
  });
}

export function runSettingsBridge(session: Session, channel?: string): RunSettingsBridge {
  const at = (): string => channel ?? session.host.currentChannel;
  const say = (text: string): void => session.store.dispatch({ type: 'system', channel: at(), text, level: 'info' });
  const factory = (): { readonly owner: string; readonly runners: readonly Runner[]; readonly set: (ws: string, r: RunsWith) => void } | undefined => {
    const ext = factoryExtensionOf(session);
    const owner = ext?.turnOf?.(at()) ?? ext?.ownerOf?.(at());
    if (!ext || owner === undefined || !ext.runnerList || !ext.setRunsWith) return undefined;
    return { owner, runners: ext.runnerList(), set: ext.setRunsWith };
  };
  return {
    options: () => {
      const state = session.store.getState();
      const f = factory();
      const machines = machinesOf(session);
      return {
        models: state.models.map((m) => ({ value: m.value, label: m.label })),
        ...(f ? { runsWith: runsWithOptions(f.runners).map((o) => ({ key: o.key, label: o.label, ...(o.cannot ? { cannot: o.cannot } : {}) })) } : {}),
        places: [
          // On a factory: the asking member's own computers. They take the chat (continue_on), not a command's copy.
          ...memberComputersOf(session, at()).map((name) => ({ name, kind: 'computer' as const, state: 'online' as const, only: 'continue_on' as const })),
          ...(machines ? placeOptions(machines.places(), machines.list(), state.factories ?? []) : []),
        ],
      };
    },
    setModel: (model) => {
      const state = session.store.getState();
      const found = state.models.find((m) => m.value === model || m.label.toLowerCase() === model.toLowerCase());
      if (!found) throw new Error(`No model called ${model} here. Read run_options for the models.`);
      if (!at().startsWith(WS) || !session.workbench) throw new Error('Only a chat in a project or a worktree keeps its own model.');
      session.workbench.setModel(at(), found.value);
      say(`Switched to ${found.label} from the next message.`);
      return `Switched to ${found.label} from the next message. Say so in one line, then go on with what was asked.`;
    },
    setRunsWith: (choice) => {
      const f = factory();
      if (!f) throw new Error('What a chat runs with is picked only on a factory.');
      const picked = pickRunsWith(choice, f.runners);
      f.set(at().slice(WS.length), picked.runsWith);
      say(`Runs with ${picked.label} from the next message.`);
      return `Switched: it runs with ${picked.label} from the next message. Say so in one line, then go on with what was asked.`;
    },
  };
}

/** On a factory: whose turn this chat's run settings are now (its owner's, or another member's who wrote: BLG-1766), and the member who wrote last. */
export function factoryTurnOf(session: Session, channel?: string): { readonly owner: string; readonly turnBy: string | undefined } | undefined {
  const at = channel ?? session.host.currentChannel;
  const ext = factoryExtensionOf(session);
  const owner = ext?.turnOf?.(at) ?? ext?.ownerOf?.(at);
  return owner === undefined ? undefined : { owner, turnBy: turnByOf(session, at) };
}
