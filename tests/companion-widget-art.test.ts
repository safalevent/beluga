import { describe, expect, it } from 'vitest';
import { drawnFor, matrixOf } from '../packages/companion/lib/widget-art.js';

/** The Home screen widgets' pictures (docs/sentinel-bots.md): worked out once, painted by the phone. */
const tile = (o: object) => ({ id: 'd/t', dashboard: 'd', tile: 't', board: 'B', title: 'Revenue', kind: 'number', tone: 'good', points: [1, 3, 2, 5], bot: { name: 'Bay', species: 'blue', tint: 'navy', mood: 'idle' }, ...o }) as Parameters<typeof drawnFor>[0][number];

describe('what the Home screen paints', () => {
  it('each size has its water, and a look is there once however many tiles it has', () => {
    const got = drawnFor([tile({}), tile({ id: 'd/u' }), tile({ id: 'd/v', share: 0.5 }), tile({ id: 'd/w', bars: true })]);
    expect(Object.keys(got.looks)).toHaveLength(1);
    for (const t of got.tiles) expect(Object.keys(t.scenes!)).toEqual(['small', 'wide', 'large']);
    expect(got.tiles[0]!.scenes!.small.whale).toBeDefined();
    expect(got.tiles[3]!.scenes!.wide.bars).toHaveLength(4);
    expect(JSON.stringify(got)).not.toMatch(/NaN|Infinity|null/);
    // Small enough to be handed over whole, with a full board.
    expect(JSON.stringify(drawnFor(Array.from({ length: 60 }, (_, i) => tile({ id: `d/${i}`, points: Array.from({ length: 40 }, (_, k) => (k * 7) % 11) })))).length).toBeLessThan(400_000);
  });

  it('words, and a tile nobody keeps, have no picture that would be wrong', () => {
    const got = drawnFor([tile({ kind: 'text', points: undefined }), tile({ bot: undefined })]);
    expect(got.tiles[0]!.scenes).toBeUndefined();
    expect(got.tiles[1]!.look).toBeUndefined();
  });

  it('reads the drawings’ transforms', () => {
    expect(matrixOf('translate(10 5) scale(2)')).toEqual([2, 0, 0, 2, 10, 5]);
    expect(matrixOf('rotate(90)').map((x) => x + 0)).toEqual([0, 1, -1, 0, 0, 0]);
    expect(matrixOf(undefined)).toEqual([1, 0, 0, 1, 0, 0]);
  });
});
