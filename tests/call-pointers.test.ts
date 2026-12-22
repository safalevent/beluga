import { describe, expect, it } from 'vitest';
import { BLANKS_TO_TRUST, MISSES_TO_CLEAN, NEW_PROBE, PROBE_COLORS, type ProbeState, isProbe, judge, probeColor } from '../packages/mac/src/call/leak-probe.js';
import { parseStage } from '../src/shared/calls.js';

describe('pointers glide on the others’ screens (BLG-733)', () => {
  it('Beluga says it has the fast pointer channel; older ones don’t, and get pointers the old way', () => {
    expect(parseStage('{"k":"streams","by":"a","cam":"c1","pointers":true}')).toMatchObject({ pointers: true });
    expect(parseStage('{"k":"streams","by":"a","cam":"c1"}')).not.toHaveProperty('pointers');
  });
});

describe('the sharer’s overlay stays out of what they share (BLG-736)', () => {
  const pixel = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const run = (readings: Array<[number, number, number] | undefined>): ProbeState => readings.reduce<ProbeState>((p, r) => judge(p, r), NEW_PROBE);

  it('both probe colours found in the capture, in turn: it’s in the picture', () => {
    let p = NEW_PROBE;
    p = judge(p, pixel(probeColor(p)));
    expect(p.verdict).toBe('unknown');
    p = judge(p, pixel(probeColor(p)));
    expect(p.verdict).toBe('leaks');
    // A capture shifts colours a little: still found.
    expect(isProbe([240, 20, 230], PROBE_COLORS[0])).toBe(true);
  });

  it('a corner that is the probe colour by chance once isn’t enough; not found, it’s out', () => {
    expect(run([pixel(PROBE_COLORS[0]), pixel(PROBE_COLORS[0])]).verdict).toBe('unknown');
    expect(run(Array.from({ length: MISSES_TO_CLEAN }, () => [30, 30, 30] as [number, number, number])).verdict).toBe('clean');
    // No frames to read: after a while macOS is trusted, as before.
    expect(run(Array.from({ length: BLANKS_TO_TRUST }, () => undefined)).verdict).toBe('clean');
  });
});
