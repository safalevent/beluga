import { describe, expect, it } from 'vitest';
import { carries } from '../src/net/carries.js';

/** A link hyperdht calls open may carry nothing (BLG-1724): only a packet from the other side proves it. */
describe('does a link carry', () => {
  it('yes once a packet came in', async () => {
    const raw = { packetsReceived: 0 };
    setTimeout(() => (raw.packetsReceived = 1), 30);
    expect(await carries({ rawStream: raw }, 2_000)).toBe(true);
  });

  it('no when nothing came in time, or it closed first', async () => {
    expect(await carries({ rawStream: { packetsReceived: 0 } }, 40)).toBe(false);
    expect(await carries({ rawStream: { packetsReceived: 0, destroyed: true } }, 60_000)).toBe(false);
  });

  it('yes at once for a stream that counts no packets (the relay, TCP)', async () => {
    expect(await carries({ rawStream: {} }, 60_000)).toBe(true);
    expect(await carries({}, 60_000)).toBe(true);
  });
});
