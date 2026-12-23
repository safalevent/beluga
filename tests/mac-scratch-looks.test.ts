import { describe, expect, it } from 'vitest';
import { ScratchLooks } from '../packages/mac/src/layout/panel/scratch-looks.js';
import { mergeScratch, sortMerged } from '../packages/mac/src/layout/panel/scratch-threads.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function setUp() {
  const beats: Array<{ tick: () => void; ms: number }> = [];
  const looks = new ScratchLooks<string>({
    signature: (v) => v,
    canLook: () => true,
    repeat: (tick, ms) => {
      const beat = { tick, ms };
      beats.push(beat);
      return () => void beats.splice(beats.indexOf(beat), 1);
    },
  });
  return { looks, beats };
}

/** BLG-1752: the tab, All and the dots share one look per folder, and coming back shows the last one at once. */
describe('shared looks at scratch folders', () => {
  it('asks once for everyone watching, as often as the keenest wants, and stops with the last one', async () => {
    const { looks, beats } = setUp();
    let asked = 0;
    const ask = (): Promise<string> => Promise.resolve(`look ${++asked}`);
    const stopDot = looks.watch('a', ask, 4000, () => undefined);
    const stopTab = looks.watch('a', ask, 1200, () => undefined);
    expect(asked).toBe(1);
    expect(beats.map((b) => b.ms)).toEqual([1200]);
    stopTab();
    expect(beats.map((b) => b.ms)).toEqual([4000]);
    stopDot();
    expect(beats).toEqual([]);
  });

  it('keeps the last listing for the next time, and through a failed look', async () => {
    const { looks, beats } = setUp();
    let answer: () => Promise<string> = () => Promise.resolve('files');
    let told = 0;
    looks.watch('a', () => answer(), 1200, () => told++)();
    await settle();
    expect(looks.last('a')).toBe('files');

    answer = () => Promise.reject(new Error('busy'));
    looks.watch('a', () => answer(), 1200, () => told++);
    expect(looks.last('a')).toBe('files');
    await settle();
    expect(looks.last('a')).toBe('files');
    expect(looks.failed('a')).toBe(false);

    // The same listing again tells nobody; a new one does.
    answer = () => Promise.resolve('files');
    beats[0]!.tick();
    await settle();
    expect(told).toBe(0);
    answer = () => Promise.resolve('more files');
    beats[0]!.tick();
    await settle();
    expect(told).toBe(1);
  });

  it('says a first look failed, and tries afresh when opened again', async () => {
    const { looks } = setUp();
    const stop = looks.watch('a', () => Promise.reject(new Error('gone')), 1200, () => undefined);
    await settle();
    expect(looks.failed('a')).toBe(true);
    stop();
    looks.watch('a', () => Promise.resolve('files'), 1200, () => undefined);
    expect(looks.failed('a')).toBe(false);
    await settle();
    expect(looks.last('a')).toBe('files');
  });
});

describe('sorting All', () => {
  it('puts what can be looked at first across the folders, newest first in each part', () => {
    const f = (path: string, mtime: number) => ({ path, mtime });
    const rows = mergeScratch([{ files: [f('a.log', 9), f('a.png', 2)] }, undefined, { files: [f('b.png', 5), f('a.log', 1)] }], () => true);
    expect(sortMerged(rows, 'newest').map((r) => r.key)).toEqual(['0:a.log', '2:b.png', '0:a.png', '2:a.log']);
    expect(sortMerged(rows, 'viewable').map((r) => r.key)).toEqual(['2:b.png', '0:a.png', '0:a.log', '2:a.log']);
  });
});
