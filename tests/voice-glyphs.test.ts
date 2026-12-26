import { describe, expect, it } from 'vitest';
import { movingFrom, piecesOf, regraph, typed } from '../src/shared/voice-glyphs.js';

it('keeps every letter that stayed when what was heard changes, wherever the change is', () => {
  let n = 0;
  const id = (): number => ++n;
  const a = regraph([], 'open the page', id);
  // More words, a comma put in the middle, then the first words found later.
  const b = regraph(a, 'open the page and', id);
  expect(b.slice(0, a.length)).toEqual(a);
  const c = regraph(b, 'open the page, and', id);
  expect(c.filter((g) => !b.includes(g)).map((g) => g.text)).toEqual([',']);
  const d = regraph(c, 'Please open the page, and', id);
  expect(d.slice(7)).toEqual(c);
  // The first words found while the last ones come.
  const e = regraph(regraph([], 'settings page and check', id), 'Please open the settings page, and check the microphone', id);
  expect(e.slice(16, 29).every((g, i) => i === 0 || g.id === e[i + 15]!.id + 1)).toBe(true);
  expect(new Set(d.map((g) => g.id)).size).toBe(d.length);
});

it('never takes apart letters that belong together', () => {
  expect(piecesOf('s\u0327o\u0308')).toEqual(['s\u0327', 'o\u0308']);
  expect(piecesOf('नमस्ते दुनिया')).toEqual(['नमस्ते', ' ', 'दुनिया']);
});

describe('a long text', () => {
  it('moves only at its end, which starts at a word and moves on in steps', () => {
    const words = (n: number): string => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
    expect(movingFrom(words(50))).toBe(0);
    const long = words(2_000);
    const from = movingFrom(long);
    expect(long[from]).toBe(' ');
    expect(long.length - from).toBeLessThan(1_000);
    expect(movingFrom(`${long} more`)).toBe(from);
  });

  it('that ends with much at once moves from where it did, at a word', () => {
    const long = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');
    expect(movingFrom(long, 0)).toBe(0);
    const from = movingFrom(long, 302);
    expect(long[from]).toBe(' ');
    expect(from - 302).toBeLessThan(10);
    expect(movingFrom(long, 1e6)).toBe(movingFrom(long));
  });
});

it('runs the rest in once you are done: letter by letter, and soon there however much it is', () => {
  const frames = (total: number, quick: boolean): number => {
    let n = 0;
    for (let shown = 0; shown < total; n++) shown = typed(shown, total, 16, quick);
    return n;
  };
  expect(frames(20, true)).toBeGreaterThan(5);
  expect(frames(1_500, true) * 16).toBeLessThan(1_200);
  expect(frames(300, true)).toBeLessThan(frames(300, false) / 2);
});
