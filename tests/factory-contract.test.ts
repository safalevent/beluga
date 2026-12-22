import { describe, expect, it } from 'vitest';
import { METHODS } from '../src/ipc/api.js';
import { MEMBER, memberMay } from '../src/factory/member-coverage.js';
import { DEMO_FACTORY_LINK } from '../src/machines/demo.js';
import { mayWork, maySee, normalizeJoin } from '../src/shared/factory.js';

/** The factory contract (BLG-1521): one check, a table for members, and the demo's build-box. */

describe('what a member may do', () => {
  it('names every API method, and nothing else', () => {
    expect(Object.keys(MEMBER).sort()).toEqual([...METHODS].sort());
    expect(memberMay('no.such')).toBe('refuse');
    expect(memberMay('factory.invite')).toBe('admin');
    expect(memberMay('account.signOut')).toBe('refuse');
  });

  it('lets only the owner and whom they let in work on a claimed item, and see a private one', () => {
    const claimed = { owner: 'aa'.repeat(8), access: 'claimed' as const, letIn: ['bb'.repeat(8)] };
    expect(mayWork(claimed, 'cc'.repeat(8))).toBe(false);
    expect(maySee(claimed, 'cc'.repeat(8))).toBe(true);
    expect(mayWork(claimed, 'bb'.repeat(8))).toBe(true);
    expect(maySee({ ...claimed, access: 'private' }, 'cc'.repeat(8))).toBe(false);
  });

  it('reads a code however it was typed', () => {
    expect(normalizeJoin('build-box 2468')).toEqual({ code: 'BUILDBOX2468' });
    expect(normalizeJoin(DEMO_FACTORY_LINK)).toEqual({ link: DEMO_FACTORY_LINK });
    expect(normalizeJoin('nope')).toBeUndefined();
  });
});

