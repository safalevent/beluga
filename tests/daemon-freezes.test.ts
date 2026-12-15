import { describe, expect, it } from 'vitest';
import { lowPriority } from '../src/workspaces/archive-git.js';
import { STAT_BATCH, mapLimited } from '../src/workspaces/disk.js';

/** BLG-1322: what froze the daemon for 10–40 s, kept off its thread. */
describe('daemon freezes (BLG-1322)', () => {
  it('a disk walk has at most a batch of stat calls open at once, answers in order', async () => {
    let open = 0;
    let most = 0;
    const items = Array.from({ length: 200 }, (_, i) => i);
    const out = await mapLimited(items, async (i) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 0));
      open -= 1;
      return i * 2;
    });
    expect(most).toBe(STAT_BATCH);
    expect(out).toEqual(items.map((i) => i * 2));
    expect(await mapLimited([], async () => 1)).toEqual([]);
  });

  it('packs tar at the lowest CPU priority (none on Windows)', () => {
    expect(lowPriority('tar', ['-c'], 'win32')).toEqual(['tar', ['-c']]);
    const [cmd, args] = lowPriority('tar', ['-c'], 'darwin');
    if (cmd === 'tar') expect(args).toEqual(['-c']);
    else expect(args).toEqual(['-n', '19', 'tar', '-c']);
  });
});
