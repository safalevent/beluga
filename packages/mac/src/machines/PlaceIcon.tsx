import type { TaggedPlace } from '@beluga/shared/place-mentions.js';
import { Icon } from '../components/Icon.js';
import { placeMark } from './MachineMark.js';
import { currentMachines } from './use-machines.js';

/** A place's own mark: a factory's, a computer's as Runs on shows it, or this computer's. */
export function PlaceIcon({ place, size }: { place: Pick<TaggedPlace, 'id' | 'kind' | 'platform'>; size: number }) {
  if (place.kind === 'factory') return <Icon name="factory" size={size} />;
  return <>{placeMark(place.kind === 'here' ? undefined : (currentMachines().find((m) => m.id === place.id) ?? { platform: place.platform }), size)}</>;
}
