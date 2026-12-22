import { describe, expect, it } from 'vitest';
import type { MachineView } from '../src/machines/machines.js';
import { buildPlaces, elsewhere, factoryPlaceId, placeMachines } from '../src/shared/places.js';

/** The place model (BLG-1637): one list of where work can run, that every feature reads. */

const HERE = { name: 'This Mac', platform: 'macos' as const };
const BOX = { id: 'b'.repeat(64), name: 'lucebox', online: true };
const computer = (id: string, name: string, status: MachineView['status'] = 'online'): MachineView => ({ id, name, platform: 'linux', pairedAt: 1, status, skew: 'same' });

describe('buildPlaces', () => {
  it('lists here and the factory for a member with no computers of their own', () => {
    const places = buildPlaces(HERE, [], [BOX]);
    expect(places).toEqual([
      { id: 'here', kind: 'here', name: 'This Mac', platform: 'macos', online: true },
      { id: factoryPlaceId(BOX), kind: 'factory', name: 'lucebox', platform: 'linux', online: true, factoryId: BOX.id },
    ]);
    // Runs on, Move To and routing read them as computers: the factory is one.
    expect(placeMachines(places, []).map((m) => [m.id, m.name, m.status])).toEqual([[factoryPlaceId(BOX), 'lucebox', 'online']]);
  });

  it('lists a computer of yours that is also a factory once, as the factory', () => {
    const own = computer(factoryPlaceId(BOX), 'box-computer');
    const mini = computer('m'.repeat(16), 'Mac mini');
    const places = buildPlaces(HERE, [mini, own], [BOX]);
    expect(elsewhere(places).map((p) => [p.kind, p.name])).toEqual([
      ['computer', 'Mac mini'],
      ['factory', 'lucebox'],
    ]);
    // Your own computer's view is kept as it is (its info, its status).
    expect(placeMachines(places, [mini, own])).toEqual([mini, own]);
  });

  it('keeps an offline factory, offline', () => {
    const [, off] = buildPlaces(HERE, [], [{ ...BOX, online: false }]);
    expect(off).toMatchObject({ kind: 'factory', online: false });
    expect(placeMachines([off!], [])[0]!.status).toBe('offline');
  });
});
