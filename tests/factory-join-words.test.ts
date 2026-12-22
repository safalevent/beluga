import { describe, expect, it } from 'vitest';
import { dialProblem } from '../src/factory/invites.js';
import { demoFactory, DEMO_FACTORY_LINK } from '../src/machines/demo.js';
import { factoryIdOfLink, factoryInviteIn, factoryLine } from '../packages/mac/src/factory/join/factory-words.js';

describe('a factory invite in a message (BLG-1527)', () => {
  it('finds the link inside a friend’s words, and the factory it opens', () => {
    const said = `Theo set up build-box as our factory. Join it: ${DEMO_FACTORY_LINK} (or the code BUILDBOX2468)`;
    expect(factoryInviteIn(said)).toBe(DEMO_FACTORY_LINK);
    expect(factoryIdOfLink(DEMO_FACTORY_LINK)).toBe(demoFactory().id);
    expect(factoryInviteIn('Join my channel: beluga://join#abc')).toBeUndefined();
  });

  it('says a factory’s line: kind, people and what is in the queue', () => {
    const view = demoFactory(0);
    expect(factoryLine(view)).toBe('Ubuntu 24.04 · 3 people · 4 in the queue');
    expect(factoryLine({ ...view, online: false })).toBe('Ubuntu 24.04 · offline');
    expect(factoryLine({ ...view, queue: [] })).toBe('Ubuntu 24.04 · 3 people · nothing in the queue');
  });
});

describe('a join that fails says why (BLG-1692)', () => {
  const tried = (code: string) => [{ way: 'p2p' as const, outcome: 'refused' as const, code, ms: 4 }];
  it('never says nobody answers for a factory that is there', () => {
    expect(dialProblem({ tried: tried('PEER_CONNECTION_FAILED'), dht: 'ok', found: 'yes' })).toBe('The factory is there, but Beluga couldn’t open a link to it (PEER_CONNECTION_FAILED). Try again in a minute. If it keeps happening, a firewall on either side may block it.');
    expect(dialProblem({ tried: [], dht: 'ok', found: 'no' })).toMatch(/^Nobody is listening for that invite: it was used or has expired, or the factory is off/);
    expect(dialProblem({ tried: [], dht: 'unreachable', found: 'unknown' })).toMatch(/can’t reach the network from this computer/);
    expect(dialProblem({ tried: [{ way: 'p2p', outcome: 'failed', ms: 1 }], dht: 'unknown', found: 'unknown' })).toBe('Beluga couldn’t reach the factory just now. Try again in a minute.');
  });
});
