import { describe, expect, it } from 'vitest';
import { devDriveHelps, fullSeconds, pickCopy } from '../src/shared/copy-choice.js';
import type { RepoWeight } from '../src/shared/worktree-copy.js';

/**
 * BLG-1051, BLG-1066: Automatic makes an instant copy when a full one costs something you'd notice,
 * and brings the caches along only when there's a lot of them.
 */

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const weight = (w: Partial<RepoWeight> = {}): RepoWeight => ({ trackedFiles: 2_000, trackedBytes: 80 * MB, freeBytes: 400 * GB, canClone: true, ...w });

describe('pickCopy', () => {
  it('makes a clean instant copy once a full one is noticeable: 15 s, or a gigabyte', () => {
    const slow = pickCopy('auto', 'default', weight({ trackedBytes: 600 * MB, trackedFiles: 60_000 }));
    expect(slow.use).toBe('instant');
    expect(slow.why).toMatch(/^Instant copy: this project is 600 MB in 60,000 files, a full copy takes about 20 s\. An instant copy takes seconds, shares its space with the main folder and starts as clean as a full copy\.$/);
    const big = pickCopy('auto', 'default', weight({ trackedBytes: 3 * GB, trackedFiles: 20_000 }));
    expect(big.use).toBe('instant');
    expect(big.why).toContain('a full copy takes about 40 s and each full copy takes 3.0 GB of space');
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 900 * MB, trackedFiles: 300_000 })).use).toBe('instant');
  });

  it('copies instantly when a full copy would eat into the space left', () => {
    const tight = pickCopy('auto', 'default', weight({ trackedBytes: 700 * MB, trackedFiles: 5_000, freeBytes: 15 * GB }));
    expect(tight.use).toBe('instant');
    expect(tight.why).toContain('it would use 700 MB of the 15 GB free');
    // A small project never counts as too big for the disk.
    expect(pickCopy('auto', 'default', weight({ freeBytes: 5 * GB })).use).toBe('full');
  });

  it('goes by what the last full copy really took, once there was one', () => {
    expect(pickCopy('auto', 'default', weight({ fullSeconds: 25 })).use).toBe('instant');
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 900 * MB, trackedFiles: 9_000, fullSeconds: 6 })).use).toBe('full');
    expect(fullSeconds(weight({ trackedBytes: 20 * GB, fullSeconds: 12 }))).toBe(12);
  });

  it('does what you chose, and says when an instant copy can’t be done here', () => {
    expect(pickCopy('full', 'yours', weight({ trackedBytes: 14 * GB })).use).toBe('full');
    expect(pickCopy('instant', 'beluga.json', weight()).use).toBe('instant');
    expect(pickCopy('cached', 'yours', weight())).toMatchObject({ use: 'cached', why: expect.stringContaining('with everything in it') });
    const no = pickCopy('cached', 'yours', weight({ canClone: false, cantClone: 'the project is on another disk than Beluga’s worktrees' }));
    expect(no.use).toBe('full');
    expect(no.why).toBe('Full copies for now: the project is on another disk than Beluga’s worktrees.');
  });
});

describe('devDriveHelps (BLG-1062)', () => {
  const heavy = weight({ trackedBytes: 14 * GB, trackedFiles: 210_000, canClone: false, cantClone: 'its drive can’t make instant copies (a Dev Drive can)' });
  it('not before Windows 11 22H2, off Windows, with submodules, where it clones already, or for a quick project', () => {
    expect(devDriveHelps('win32', '10.0.19045', heavy, false)).toBe(false);
    expect(devDriveHelps('darwin', '25.6.0', heavy, false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', heavy, true)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', { ...heavy, canClone: true }, false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', weight({ canClone: false }), false)).toBe(false);
    expect(devDriveHelps('win32', '10.0.22631', undefined, false)).toBe(false);
  });
});
