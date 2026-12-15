import { describe, expect, it } from 'vitest';
import { demoMachines } from '../src/machines/demo.js';
import type { MachineView } from '../src/machines/machines.js';
import { placeNewWork } from '../src/machines/placement.js';

/** Where new work goes (BLG-780). */

const T = 1_762_600_000_000;
const [mini, aws] = demoMachines({ projects: [] }, T) as [MachineView, MachineView];

describe('Run New Work On', () => {
  const here = { name: 'This Mac', loadPerCore: 0.9 };

  it('here, a computer by name, or the least busy that’s ready', () => {
    expect(placeNewWork('here', [mini, aws], here)).toMatchObject({ where: 'here' });
    expect(placeNewWork(aws.id, [mini, aws], here)).toMatchObject({ where: 'computer', id: aws.id });
    // The Mac mini is far less busy than the build-box and this Mac.
    expect(placeNewWork('best', [mini, aws], here)).toMatchObject({ where: 'computer', id: mini.id });
    expect(placeNewWork('best', [mini, aws], { name: 'This Mac', loadPerCore: 0 })).toMatchObject({ where: 'here' });
  });

  it('a computer that isn’t ready means this one, said in words', () => {
    const off = { ...mini, status: 'offline' as const };
    expect(placeNewWork(mini.id, [off, aws], here)).toMatchObject({ where: 'here', why: expect.stringMatching(/Mac mini at home isn’t ready \(offline\)/) });
    expect(placeNewWork('best', [off], here)).toMatchObject({ where: 'here', why: expect.stringMatching(/None of your computers is ready/) });
    expect(placeNewWork('0123456789abcdef', [mini], here)).toMatchObject({ where: 'here' });
    const older = { ...aws, readOnly: true };
    expect(placeNewWork(aws.id, [older], here).why).toMatch(/on another version/);
  });
});
