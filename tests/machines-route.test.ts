import { describe, expect, it } from 'vitest';
import { demoMachines } from '../src/machines/demo.js';
import { projectThere, routeWork } from '../src/machines/route.js';

/**
 * Start the work on that computer (BLG-788): Runs on's pick made concrete (this Mac, or a computer
 * that can take it now), and the project there found by its origin, else its name, else to be made
 * ready first.
 */

const [mini, aws] = demoMachines({ projects: [] }, Date.now());
const machines = [mini!, aws!];
const base = { machines, hereName: 'This Mac', runtime: 'claude' };

describe('where new work goes', () => {

  it('a computer by name, with its project there by origin', () => {
    const route = routeWork({ ...base, runsOn: aws!.id, project: { name: 'api', origin: 'https://github.com/kayraucklnc/bob-api' } });
    expect(route).toMatchObject({ where: 'computer', project: 'bob-api' });
    expect(route.where === 'computer' && route.machine.id).toBe(aws!.id);
  });

  it('a project the computer doesn’t have: to be made ready there first', () => {
    const route = routeWork({ ...base, runsOn: aws!.id, project: { name: 'landing', origin: 'git@github.com:kayraucklnc/landing.git' } });
    expect(route).toMatchObject({ where: 'computer' });
    expect(route.where === 'computer' && route.project).toBeUndefined();
  });

  it('a computer that can’t run it now (Codex signed out there) runs here, said in words', () => {
    const route = routeWork({ ...base, runtime: 'codex', runsOn: aws!.id });
    expect(route).toEqual({ where: 'here', why: 'build-box isn’t ready (Codex isn’t signed in there), so new work runs on This Mac for now.' });
  });

  it('a computer with Codex signed in and Claude not takes Codex work, and holds Claude work (BLG-1325)', () => {
    const codexOnly = { ...aws!, info: { ...aws!.info!, runtimes: [{ id: 'claude', state: 'signed_out' as const }, { id: 'codex', state: 'ready' as const }] } };
    const list = [mini!, codexOnly];
    const codex = routeWork({ ...base, machines: list, runtime: 'codex', runsOn: aws!.id });
    expect(codex.where).toBe('computer');
    const claude = routeWork({ ...base, machines: list, runtime: 'claude', runsOn: aws!.id });
    expect(claude).toEqual({ where: 'here', why: 'build-box isn’t ready (Claude isn’t signed in there), so new work runs on This Mac for now.' });
  });

  it('an offline one runs here', () => {
    const route = routeWork({ ...base, runsOn: aws!.id, machines: [mini!, { ...aws!, status: 'offline' }] });
    expect(route.where).toBe('here');
  });


  it('finds the project by origin, else by name', () => {
    expect(projectThere(mini!, { name: 'whatever', origin: 'git@github.com:kayraucklnc/landing.git' })).toBe('landing');
    expect(projectThere(mini!, { name: 'landing' })).toBe('landing');
    expect(projectThere(aws!, { name: 'landing' })).toBeUndefined();
    // The same name from another repository isn't it (two Plastic repos both added as "game").
    const d2 = { ...mini!, info: { ...mini!.info!, projects: [{ name: 'game', origin: 'plastic:Cloud Repositories/lab-d2@team@unity' }] } };
    expect(projectThere(d2 as never, { name: 'game', origin: 'plastic:Cloud Repositories/lab-d@team@unity' })).toBeUndefined();
    expect(projectThere(d2 as never, { name: 'game', origin: 'plastic:cloud repositories/LAB-D2@team@cloud' })).toBe('game');
  });
});
