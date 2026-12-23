import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FactoryAways, doorHost, readAway, tailnetAway } from '../src/machines/factory-away.js';
import type { FactoryAway } from '../src/shared/factory-away.js';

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

  describe('over time', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('says nothing for a short drop, then the cause, and forgets it once linked', async () => {
      let found: FactoryAway | undefined = 'tailscale_off';
      const changed = vi.fn();
      const aways = new FactoryAways({ read: async () => found, changed });
      aways.down('f', `${HOST}:7643`);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(aways.reason('f')).toBeUndefined();
      // Linked again before the cause shows: it never does.
      aways.clear('f');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(changed).not.toHaveBeenCalled();

      aways.down('f', `${HOST}:7643`);
      await vi.advanceTimersByTimeAsync(3_100);
      expect(aways.reason('f')).toBe('tailscale_off');

      // Tailscale is back, and the port refuses: Beluga doesn't run there.
      found = undefined;
      aways.dialed('f', true);
      aways.down('f', `${HOST}:7643`);
      await vi.advanceTimersByTimeAsync(10);
      expect(aways.reason('f')).toBe('beluga_stopped');
      aways.clear('f');
      expect(aways.reason('f')).toBeUndefined();

      // One not on a tailnet: Can't Reach, only after a while.
      aways.down('g', undefined);
      await vi.advanceTimersByTimeAsync(3_100);
      expect(aways.reason('g')).toBeUndefined();
      await vi.advanceTimersByTimeAsync(30_000);
      aways.down('g', undefined);
      await vi.advanceTimersByTimeAsync(10);
      expect(aways.reason('g')).toBe('unknown');
      aways.stop();
    });
  });
});
