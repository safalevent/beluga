import { describe, expect, it } from 'vitest';
import { initialState, reduceDomain } from '../src/core/store.js';
import { projectsStateOf } from '../packages/mac/src/lib/projects-state-model.js';

// A window attaches while Beluga is still scanning the project folders: no projects then means
// "not known yet", and nothing should say "add a project" until the scan is done.
const project = { root: '/code/app' };

describe('whether this computer has projects', () => {
  it('is ready as soon as a project is here, whatever the scan says', () => {
    expect(projectsStateOf({ projects: [project], projectsLoaded: false })).toBe('ready');
    expect(projectsStateOf({ projects: [project], projectsLoaded: true })).toBe('ready');
  });

  it('follows the state a daemon really sends: loading at first, empty after its scan', () => {
    const started = initialState('room');
    expect(projectsStateOf(started)).toBe('loading');
    expect(projectsStateOf(reduceDomain(started, { type: 'projects_loaded' }))).toBe('empty');
  });
});
