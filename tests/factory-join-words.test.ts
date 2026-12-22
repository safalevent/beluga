import { describe, expect, it } from 'vitest';
import { demoFactory, DEMO_FACTORY_LINK } from '../src/machines/demo.js';
import { factoryIdOfLink, factoryInviteIn } from '../packages/mac/src/factory/join/factory-words.js';

describe('a factory invite in a message (BLG-1527)', () => {
  it('finds the link inside a friend’s words, and the factory it opens', () => {
    const said = `Theo set up build-box as our factory. Join it: ${DEMO_FACTORY_LINK} (or the code BUILDBOX2468)`;
    expect(factoryInviteIn(said)).toBe(DEMO_FACTORY_LINK);
    expect(factoryIdOfLink(DEMO_FACTORY_LINK)).toBe(demoFactory().id);
    expect(factoryInviteIn('Join my channel: beluga://join#abc')).toBeUndefined();
  });
});

