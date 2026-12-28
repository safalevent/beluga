import { describe, expect, it } from 'vitest';
import { doorHost, readAway, tailnetAway } from '../src/machines/factory-away.js';

const HOST = 'lucebox.tail1.ts.net';
const running = (peer: object | undefined, self = true) => ({ BackendState: 'Running', Self: { Online: self }, Peer: (peer ? { k: { DNSName: `${HOST}.`, ...peer } } : {}) as Record<string, { DNSName?: string; Online?: boolean }> });

describe('why a factory can’t be reached', () => {
  it('reads it from Tailscale’s status here', async () => {
    expect(readAway({ BackendState: 'Stopped' }, HOST)).toBe('tailscale_off');
    expect(readAway({ BackendState: 'NeedsLogin' }, HOST)).toBe('tailscale_login');
    expect(readAway(running(undefined), HOST)).toBe('tailscale_account');
    expect(readAway(running({ Online: false }), HOST)).toBe('factory_off_tailscale');
    expect(readAway(running({ Online: true }), HOST)).toBeUndefined();
    // No internet here: every peer looks off, and that isn't the factory's doing.
    expect(readAway(running({ Online: false }, false), HOST)).toBeUndefined();
    expect(doorHost('Lucebox.tail1.ts.net:7643')).toBe(HOST);
    expect(await tailnetAway(HOST, async () => ({ code: 1, out: '', err: 'failed to connect' }))).toBe('tailscale_off');
    expect(await tailnetAway(HOST, () => Promise.reject(Object.assign(new Error('no'), { code: 'NOT_INSTALLED' })))).toBe('tailscale_missing');
  });
});
