import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { readLine, seriesOf } from '../src/core/sentinel/metrics.js';

/** The rework (BLG-246, docs/sentinel.md §10 and §12): tile kinds, keeping series and outputs, Add a Tile's drafts, the Sentinel chat. */

const tmp: string[] = [];
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('keeping a whole array, and a step’s output', () => {
  it('a series from numbers, rows (x and y named or found) or an object of numbers', () => {
    expect(seriesOf([3, '4', 5])).toEqual([{ x: '1', y: 3 }, { x: '2', y: 4 }, { x: '3', y: 5 }]);
    expect(seriesOf([{ day: 'Mon', revenue: 3120, n: 2 }, { day: 'Tue', revenue: '3,400', n: 3 }])).toEqual([{ x: 'Mon', y: 3120 }, { x: 'Tue', y: 3400 }]);
    expect(seriesOf([{ day: 'Mon', revenue: 3120, n: 2 }], 'day', 'n')).toEqual([{ x: 'Mon', y: 2 }]);
    expect(seriesOf({ Mon: 3, Tue: 5, note: 'x' })).toEqual([{ x: 'Mon', y: 3 }, { x: 'Tue', y: 5 }]);
    expect(seriesOf('[1,2]')).toEqual([{ x: '1', y: 1 }, { x: '2', y: 2 }]);
    expect(seriesOf('all good')).toBeUndefined();
    expect(seriesOf(Array.from({ length: 900 }, (_, i) => i))).toHaveLength(500);
  });

  it('a file line keeps a series or an output, and reads back', () => {
    expect(readLine(JSON.stringify({ at: 1, runId: 'r', series: [{ x: 'a', y: 1 }, { bad: true }] }))).toEqual({ at: 1, runId: 'r', series: [{ x: 'a', y: 1 }] });
    expect(readLine(JSON.stringify({ at: 1, runId: 'r', output: { text: 'hi', format: 'odd' } }))).toEqual({ at: 1, runId: 'r', output: { text: 'hi', format: 'text' } });
  });
});
