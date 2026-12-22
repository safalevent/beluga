import { describe, expect, it } from 'vitest';
import { layoutGraph } from '../packages/mac/src/views/history/graph.js';

/** The History view's graph and words (Mac), and the project home's line about main. */

const c = (hash: string, ...parents: string[]) => ({ hash, parents });

describe('layoutGraph', () => {
  it('a merge reaches over to a second lane, which joins back at the branch point', () => {
    // m merges f into main: m(b, f), b(a), f(a), a.
    const g = layoutGraph([c('m', 'b', 'f'), c('b', 'a'), c('f', 'a'), c('a')]);
    const [m, b, f, a] = g.rows;
    expect(m).toMatchObject({ lane: 0, merge: true });
    expect(m!.segments).toContainEqual({ from: 0, to: 1, fromY: 'mid', toY: 'bottom', color: 1 });
    expect(b!.lane).toBe(0);
    expect(b!.segments).toContainEqual({ from: 1, to: 1, fromY: 'top', toY: 'bottom', color: 1 });
    expect(f!.lane).toBe(1);
    expect(f!.color).toBe(1);
    // Both lanes wait for a: they meet at its node.
    expect(a!.lane).toBe(0);
    expect(a!.segments).toEqual([
      { from: 0, to: 0, fromY: 'top', toY: 'mid', color: 0 },
      { from: 1, to: 0, fromY: 'top', toY: 'mid', color: 1 },
    ]);
    expect(g.width).toBe(2);
  });

  it('separate branch tips get their own lanes and colors; freed lanes are reused', () => {
    const g = layoutGraph([c('x', 'a'), c('y', 'a'), c('a', 'r'), c('z', 'r'), c('r')]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 0, 1, 0]);
    expect(new Set(g.rows.slice(0, 2).map((r) => r.color)).size).toBe(2);
    expect(g.rows[3]!.color).not.toBe(g.rows[1]!.color);
  });

  it('a parent not loaded yet (the next page) keeps its lane running to the bottom', () => {
    const g = layoutGraph([c('b', 'a')]);
    expect(g.rows[0]!.segments).toEqual([{ from: 0, to: 0, fromY: 'mid', toY: 'bottom', color: 0 }]);
  });
});
