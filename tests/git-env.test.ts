import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { GIT_LOCAL_ENV } from '../src/core/git-env.js';

/** Beluga started from inside git never points its own git at that repository (a bisect made one bare). */
describe('git’s own variables', () => {
  it('cover git’s full list, as this git says it (older ones list one more)', () => {
    const said = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
    expect(said.filter((k) => !(GIT_LOCAL_ENV as readonly string[]).includes(k))).toEqual([]);
  });
});
