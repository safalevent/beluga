import { THIS_COMPUTER, upFirst } from '../shared/assistant.js';
import type { DomainState } from '../core/store.js';
import { takenNames } from '../core/taken-names.js';
import type { FactoryView } from '../shared/factory.js';
import { MAX_PLACES, type PlaceMention, placesTagged } from '../shared/place-mentions.js';
import { type Place, factoryPlaceId } from '../shared/places.js';
import type { MachineView } from './machines.js';

/**
 * The places a message mentions ("@lucebox"), with what an agent needs to act there: read from the
 * place model, the factories as they last showed themselves and your computers' last answer.
 */

export interface MentionedPlacesDeps {
  /** The place model (Machines.places). */
  readonly places: readonly Place[];
  readonly machines: readonly MachineView[];
  /** This computer's own id, as the others know it: "here" means another computer to them. */
  readonly hereId?: string;
  readonly state: Pick<DomainState, 'factories' | 'selfId' | 'projects' | 'peers' | 'network'>;
}

const SIGN_IN = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

function onFactory(f: FactoryView | undefined): Pick<PlaceMention, 'models' | 'runsWith'> {
  if (!f) return {};
  const models = f.runners.flatMap((r) => (r.kind === 'local' ? [r.model] : [])).slice(0, 30);
  const runsWith = [...f.you.signIns.map((a) => `the user’s own ${SIGN_IN[a]}`), ...f.runners.flatMap((r) => (r.kind === 'subscription' || r.kind === 'key' ? [r.label] : []))].slice(0, 20);
  return { ...(models.length ? { models } : {}), ...(runsWith.length ? { runsWith } : {}) };
}

function onComputer(m: MachineView | undefined): Pick<PlaceMention, 'models' | 'runsWith'> {
  const ready = (m?.info?.runtimes ?? []).filter((r) => r.state === 'ready').map((r) => r.id).slice(0, 20);
  return ready.length ? { runsWith: ready } : {};
}

/** `chatOn`: the computer the chat runs on, by id (undefined: this one). */
export function mentionedPlaces(text: string, d: MentionedPlacesDeps, chatOn?: string): PlaceMention[] {
  if (!text.includes('@')) return [];
  // The boxes call this computer "This Mac" (or PC, or Linux); the agent gets its own name.
  const said = d.places.map((p) => (p.kind === 'here' ? { ...p, name: upFirst(THIS_COMPUTER) } : p));
  return placesTagged(text, said, takenNames({ selfId: d.state.selfId, projects: d.state.projects, peers: d.state.peers, friends: d.state.network.friends }))
    .slice(0, MAX_PLACES)
    .map(({ tag, place }): PlaceMention => {
      const factory = place.factoryId ? d.state.factories?.find((f) => f.id === place.factoryId) : undefined;
      const name = place.kind === 'here' ? (d.places.find((p) => p.kind === 'here')?.name ?? place.name) : place.name;
      const current = chatOn ? place.id === chatOn || (factory !== undefined && factoryPlaceId(factory) === chatOn) : place.kind === 'here';
      return {
        tag: tag.slice(0, 120),
        id: chatOn && place.kind === 'here' ? (d.hereId ?? 'unknown') : place.id,
        name: name.slice(0, 100),
        kind: place.kind === 'factory' ? 'factory' : 'computer',
        online: place.online,
        ...(current ? { current: true } : {}),
        ...(place.kind === 'factory' ? onFactory(factory) : onComputer(d.machines.find((m) => m.id === place.id))),
      };
    });
}
