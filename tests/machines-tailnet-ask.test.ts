import { describe, expect, it } from 'vitest';
import { askedOnce } from '../src/machines/tailnet-dial.js';

/** BLG-1752: a factory that stops answering fails hundreds of links at once; they share one question to Tailscale. */
describe('asking Tailscale once', () => {
  it('shares the question under way and its answer a moment, then asks again', async () => {
    let now = 0;
    let asked = 0;
    const on = askedOnce(async () => ++asked === 1, 5000, () => now);
    expect(await Promise.all(Array.from({ length: 300 }, () => on()))).toEqual(Array(300).fill(true));
    expect(asked).toBe(1);
    now = 4999;
    expect(await on()).toBe(true);
    now = 5000;
    expect(await on()).toBe(false);
    expect(asked).toBe(2);
  });

  it('never keeps a failure', async () => {
    let asked = 0;
    const on = askedOnce(() => (++asked === 1 ? Promise.reject(new Error('no')) : Promise.resolve(true)));
    await expect(on()).rejects.toThrow('no');
    expect(await on()).toBe(true);
  });
});
