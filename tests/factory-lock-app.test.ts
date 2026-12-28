import { describe, expect, it, vi } from 'vitest';
import { type LockHost, factoryLockHarden } from '../src/cli/factory-lock.js';
import { HARDEN_STEPS } from '../src/factory/lock-check.js';
import { deviceLockOffered } from '../packages/mac/src/factory/device/device-lock-model.js';

/**
 * Lock the factory from the app on its own screen (BLG-1585): the page is offered only to a window
 * on the factory's own computer, and its actions only on the device's own screen, never on the
 * factory's remote Desktop.
 */

const LOCAL = { inApp: true, webServed: false, endpointUrl: 'ws://127.0.0.1:7777' };

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } };
};
const host = (over: Partial<LockHost> = {}): LockHost & { written: string[] } => {
  const written: string[] = [];
  return { platform: 'linux', env: {}, isAdmin: () => true, session: () => ({ local: true, why: 'the device’s console (wayland)' }), read: () => undefined, write: (_d, _f, t) => void written.push(t), untrusted: () => undefined, now: () => 42, written, ...over };
};

describe('where the Device Lock page is offered', () => {
  it('only to a window of the app on the factory’s own computer, never to a driving app', () => {
    expect(deviceLockOffered(LOCAL)).toBe(true);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'ws://localhost:7777/' })).toBe(true);
    // A member's app driving the factory: its pane is a computer of theirs, through their own daemon.
    expect(deviceLockOffered({ ...LOCAL, machine: '0123456789abcdef' })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'ws://127.0.0.1:7777/machine/0123456789abcdef' })).toBe(false);
    // A browser, or the daemon's web port from elsewhere.
    expect(deviceLockOffered({ ...LOCAL, inApp: false })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, webServed: true })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'wss://build-box.tail1.ts.net/ws' })).toBe(false);
    expect(deviceLockOffered({ ...LOCAL, endpointUrl: 'not a url' })).toBe(false);
  });
});

describe('the command the page runs', () => {

  it('harden --yes skips only the question: the page asked first, and the guards still hold', async () => {
    const ran: string[][] = [];
    const ask = vi.fn(async () => 'n');
    const reading = { platform: 'linux' as const, listeners: [], tailscale: { ips: ['100.64.0.1'], tagged: true }, firewall: { tool: 'ufw' as const, active: false, tailscaleIn: false, anywhere: [] }, now: 0 };
    const deps = { read: async () => reading, run: async (s: readonly string[]) => (ran.push([...s]), { code: 0, out: '', err: '' }) };
    expect(await factoryLockHarden(io().io, ask, host(), deps, true)).toBe(0);
    expect(ask).not.toHaveBeenCalled();
    expect(ran).toEqual(HARDEN_STEPS.map((s) => [...s]));
    ran.length = 0;
    expect(await factoryLockHarden(io().io, ask, host({ isAdmin: () => false }), deps, true)).toBe(1);
    expect(ran).toEqual([]);
  });
});
