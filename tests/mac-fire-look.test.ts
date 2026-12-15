import { describe, expect, it } from 'vitest';
import { DEFAULT_FIRE, PRESETS, STARTERS, type FireLook, presetOf, starterOf } from '../packages/mac/src/chat/fire-look.js';

/** The welcome's Fire step (BLG-989): the pixel fire and the flame side by side, and None. */
describe('the welcome’s fires', () => {
  const pick = (id: string, from: FireLook = DEFAULT_FIRE): FireLook => {
    const next = { ...from, ...STARTERS.find((x) => x.id === id)!.set };
    return { ...next, preset: presetOf(next) };
  };

  it('recognises each once picked, and the two fires are presets Settings knows', () => {
    for (const x of STARTERS) expect(starterOf(pick(x.id))).toBe(x.id);
    expect(pick('pixel').preset).toBe('arcade');
    expect(pick('flame').preset).toBe('hades');
    for (const id of ['arcade', 'hades']) expect(PRESETS.some((p) => p.id === id)).toBe(true);
  });
});
