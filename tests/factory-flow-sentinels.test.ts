import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FollowBook, recipients } from '../src/factory/follow.js';
import { DEMO_FACTORY_PEOPLE } from '../src/machines/demo.js';

/** The factory's sentinels, followed by the team (BLG-1539): a run's result reaches who may see it and asked to hear. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), 'flow-follow-'));
  dirs.push(d);
  return d;
};
const { you, theo, mia, zoe } = DEMO_FACTORY_PEOPLE;
const members = [you, theo, mia, zoe];

describe('who hears of a sentinel’s run', () => {
  it('its owner and followers, nobody else', () => {
    const follows = new FollowBook(path.join(tmp(), 'follows.json'));
    follows.set('nightly', mia, true);
    follows.set('nightly', zoe, true);
    follows.set('nightly', zoe, false);
    const open = { owner: theo, access: 'open' as const, letIn: [] };
    expect(recipients(open, members, follows.followers('nightly')).sort()).toEqual([theo, mia].sort());
    // Shared with the team, it reaches nobody who didn’t ask.
    expect(recipients(open, members, [])).toEqual([theo]);
    // Someone who left the factory hears nothing.
    expect(recipients(open, [theo], ['de30a1c0ffee9999'])).toEqual([theo]);
  });

  it('never a member who can’t see a Private sentinel, followed before or not', () => {
    const owned = { owner: theo, access: 'private' as const, letIn: [] };
    expect(recipients(owned, members, [mia, you])).toEqual([theo]);
    expect(recipients({ ...owned, letIn: [mia] }, members, [mia, you]).sort()).toEqual([theo, mia].sort());
  });
});
