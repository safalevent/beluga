import { describe, expect, it } from 'vitest';
import { forksAt, grantOfLevel, levelOf, levelsFor, mayFork, menuLevel, withSecrets } from '../src/shared/share-levels.js';

/** BLG-1019: one ladder of what a friend can do, over a role and a fork grant. */
describe('share levels', () => {
  it('round-trips each level through its grant', () => {
    for (const l of ['view', 'contribute', 'fork', 'secrets'] as const) {
      const g = grantOfLevel(l);
      expect(levelOf(g.role, g.fork === 'none' ? undefined : g.fork)).toBe(l);
    }
    // Following along never forks, whatever an old grant says.
    expect(levelOf('view', 'secrets')).toBe('view');
  });

  it('offers forks only where there is something to fork', () => {
    expect(levelsFor(false).map((l) => l.value)).toEqual(['view', 'contribute']);
    expect(levelsFor(true).map((l) => l.value)).toEqual(['view', 'contribute', 'fork']);
  });

  it('secrets are a switch on "Can fork", not a level of the menu', () => {
    expect(menuLevel('secrets')).toBe('fork');
    expect(menuLevel('contribute')).toBe('contribute');
    expect(withSecrets('fork', true)).toBe('secrets');
    expect(withSecrets('fork', false)).toBe('fork');
    // The switch means nothing without a fork.
    expect(withSecrets('contribute', true)).toBe('contribute');
    expect(forksAt('secrets') && forksAt('fork')).toBe(true);
    expect(forksAt('contribute') || forksAt('view')).toBe(false);
  });

  it('a friend may fork when the owner said so, or (an older owner’s Mac) when they work there', () => {
    expect(mayFork({ role: 'contribute', forks: 'none' })).toBe(false);
    expect(mayFork({ role: 'contribute', forks: 'code' })).toBe(true);
    expect(mayFork({ role: 'contribute' })).toBe(true);
    expect(mayFork({ role: 'view' })).toBe(false);
  });
});
