import { describe, expect, it } from 'vitest';
import { landsByDefault } from '../src/shared/when-done.js';

describe('When done default', () => {
  it("is the project's own pick, else the global one; a Plastic project on Pending changes keeps that", () => {
    expect(landsByDefault({}, undefined)).toBe(false);
    expect(landsByDefault({}, 'land')).toBe(true);
    expect(landsByDefault({ scripts: { whenDone: 'branch' } }, 'land')).toBe(false);
    expect(landsByDefault({ scripts: { whenDone: 'land' } }, 'branch')).toBe(true);
    expect(landsByDefault({ scripts: { whenDone: 'land' }, plastic: { native: true, pendingChanges: true } }, 'land')).toBe(false);
  });
});
