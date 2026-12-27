import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScratchListings } from '../src/workspaces/scratch-listing.js';
import { SCRATCH_DIR, type ScratchFile } from '../src/workspaces/scratch.js';

function workspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-listing-'));
  mkdirSync(path.join(dir, SCRATCH_DIR), { recursive: true });
  return dir;
}

/** Listings on a clock and watchers driven by hand; each walk takes `took` ms. */
function setUp({ took = 5, watches = true, idleMs = 60_000 } = {}) {
  const at = { now: 1000, walks: 0, during: (): void => undefined };
  const open = new Map<string, { changed: () => void; lost: () => void }>();
  const listings = new ScratchListings({
    now: () => at.now,
    idleMs,
    list: async (): Promise<ScratchFile[]> => {
      at.walks++;
      at.during();
      at.now += took;
      return [{ path: `walk-${at.walks}`, size: 1, mtime: 1 }];
    },
    watch: (dir, changed, lost) => {
      if (!watches) return undefined;
      open.set(dir, { changed, lost });
      return () => void open.delete(dir);
    },
  });
  /** Whether asking `later` ms from now walks the folder. */
  const walksAfter = async (dir: string, later: number): Promise<boolean> => {
    at.now += later;
    const before = at.walks;
    await listings.of(dir);
    return at.walks > before;
  };
  return { listings, at, open, walksAfter };
}

afterEach(() => vi.useRealTimers());

describe('a scratch listing kept between looks', () => {
  it('walks a quiet folder once its watcher has settled, then only for a change or the slow recheck', async () => {
    const dir = workspace();
    const { walksAfter, open } = setUp();
    expect(await walksAfter(dir, 0)).toBe(true);
    expect(await walksAfter(dir, 1200)).toBe(true); // the first began before events could be trusted
    expect(await walksAfter(dir, 1200)).toBe(false);
    open.get(path.join(dir, SCRATCH_DIR))!.changed();
    expect(await walksAfter(dir, 1200)).toBe(true);
    expect(await walksAfter(dir, 1200)).toBe(false);
    expect(await walksAfter(dir, 10_000)).toBe(true);
  });

  it('walks again when a file was written during the walk', async () => {
    const dir = workspace();
    const { walksAfter, open, at } = setUp();
    await walksAfter(dir, 0);
    at.during = () => open.get(path.join(dir, SCRATCH_DIR))!.changed();
    await walksAfter(dir, 1200);
    at.during = () => undefined;
    expect(await walksAfter(dir, 1200)).toBe(true);
    expect(await walksAfter(dir, 1200)).toBe(false);
  });

  it('notices a shown folder that is made later, or replaced by another', async () => {
    const dir = workspace();
    const { walksAfter, open } = setUp();
    await walksAfter(dir, 0);
    await walksAfter(dir, 1200);
    mkdirSync(path.join(dir, '.context'));
    expect(await walksAfter(dir, 100)).toBe(true);
    expect(open.has(path.join(dir, '.context'))).toBe(true);
    await walksAfter(dir, 1200);
    mkdirSync(path.join(dir, 'other'));
    renameSync(path.join(dir, SCRATCH_DIR), path.join(dir, 'gone'));
    renameSync(path.join(dir, 'other'), path.join(dir, SCRATCH_DIR));
    expect(await walksAfter(dir, 100)).toBe(true);
  });

  it('with no change events, walks a small folder every time and a slow one a tenth of the time', async () => {
    const small = setUp({ watches: false });
    const dir = workspace();
    await small.walksAfter(dir, 0);
    expect(await small.walksAfter(dir, 100)).toBe(true);
    const slow = setUp({ watches: false, took: 200 });
    await slow.walksAfter(dir, 0);
    expect(await slow.walksAfter(dir, 1200)).toBe(false);
    expect(await slow.walksAfter(dir, 1200)).toBe(true);
  });

  it('stops trusting a watcher that failed', async () => {
    const dir = workspace();
    const { walksAfter, open } = setUp();
    await walksAfter(dir, 0);
    await walksAfter(dir, 1200);
    open.get(path.join(dir, SCRATCH_DIR))!.lost();
    expect(open.size).toBe(0);
    expect(await walksAfter(dir, 1200)).toBe(true);
    expect(await walksAfter(dir, 1200)).toBe(true);
  });

  it('shares one walk between those asking at once, and closes its watchers when nobody asks', async () => {
    const dir = workspace();
    const { listings, at, open } = setUp({ idleMs: 30 });
    await Promise.all([listings.of(dir), listings.of(dir)]);
    expect(at.walks).toBe(1);
    expect(open.size).toBe(1);
    await vi.waitFor(() => expect(open.size).toBe(0));
  });

  it.runIf(process.platform === 'darwin')('sees files made, changed and deleted on a real disk', async () => {
    const dir = workspace();
    const listings = new ScratchListings();
    const file = path.join(dir, SCRATCH_DIR, 'shots', 'a.png');
    await listings.of(dir);
    await new Promise((r) => setTimeout(r, 700));
    expect(await listings.of(dir)).toEqual([]);
    // Well inside the 10 s recheck, so only the change events can bring these.
    const soon = { timeout: 3000, interval: 50 };
    mkdirSync(path.dirname(file));
    writeFileSync(file, 'x');
    await vi.waitFor(async () => expect((await listings.of(dir)).map((f) => f.size)).toEqual([1]), soon);
    writeFileSync(file, 'xyz');
    await vi.waitFor(async () => expect((await listings.of(dir)).map((f) => f.size)).toEqual([3]), soon);
    rmSync(file);
    await vi.waitFor(async () => expect(await listings.of(dir)).toEqual([]), soon);
  });
});
