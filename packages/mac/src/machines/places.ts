import { useMemo } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { MachineView } from '@beluga/machines/machines.js';
import { type Place, buildPlaces, placeMachines } from '@beluga/shared/places.js';
import { useBeluga } from '../lib/beluga.js';
import { thisComputer, upFirst } from '../lib/os-words.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { currentFactories, useFactories } from '../factory/join/factories.js';
import { currentMachines, useMachines } from './use-machines.js';

/**
 * The place model on the Mac (BLG-1637): This Mac, your computers and the factories you're in, built
 * from the machines and factories stores (src/shared/places.ts). Runs on, Move To, Continue On,
 * start-there, the sidebar's remote work and Run New Work On all read it.
 */

const PLATFORM = { mac: 'macos', windows: 'windows', linux: 'linux' } as const;

const hereOf = (): { readonly name: string; readonly platform: Place['platform'] } => ({ name: upFirst(thisComputer()), platform: PLATFORM[keyPlatform()] });

/** Every place now, outside React. */
export const currentPlaces = (): Place[] => buildPlaces(hereOf(), currentMachines(), currentFactories());

/** Every place elsewhere as a computer (Runs on, routing), outside React. */
export const currentPlaceMachines = (): MachineView[] => placeMachines(currentPlaces(), currentMachines());

/**
 * A place's name by its id, outside React: one of your computers or a factory you're in (BLG-1654).
 * Undefined when it isn't known yet: say "that computer", never "your computer".
 */
export const placeNameOf = (id: string): string | undefined => currentPlaceMachines().find((m) => m.id === id)?.name;

/** Every place, kept up to date. */
export function usePlaces(home?: SocketClient): readonly Place[] {
  const { home: own } = useBeluga();
  const machines = useMachines(home ?? own);
  const factories = useFactories();
  return useMemo(() => buildPlaces(hereOf(), machines, factories), [machines, factories]);
}

/** Every place elsewhere as a computer, kept up to date. */
export function usePlaceMachines(home?: SocketClient): readonly MachineView[] {
  const { home: own } = useBeluga();
  const machines = useMachines(home ?? own);
  const factories = useFactories();
  return useMemo(() => placeMachines(buildPlaces(hereOf(), machines, factories), machines), [machines, factories]);
}
