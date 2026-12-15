import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { Machines } from '../src/machines/machines.js';
import { generateIdentity } from '../src/net/crypto.js';
import { MachineInfo } from '../src/machines/info.js';
import { type WakeNic, broadcastOf, magicPacket, nicsHere, sameSubnet, wakeOnLan, wakeTargets } from '../src/machines/wake.js';

/** BLG-1332: a sleeping computer on the same network is woken before it's asked again. */

const mini: WakeNic = { mac: 'a4:83:e7:01:02:03', address: '192.168.1.20', netmask: '255.255.255.0' };
const laptopHome: WakeNic = { mac: '3c:22:fb:aa:bb:cc', address: '192.168.1.42', netmask: '255.255.255.0' };
const laptopCafe: WakeNic = { mac: '3c:22:fb:aa:bb:cc', address: '10.0.7.9', netmask: '255.255.0.0' };

describe('the magic packet', () => {
  it('is six 0xFF bytes, then the MAC sixteen times', () => {
    const p = magicPacket('A4:83:E7:01:02:03');
    expect(p.length).toBe(102);
    expect([...p.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
    for (let i = 0; i < 16; i++) expect([...p.subarray(6 + i * 6, 12 + i * 6)]).toEqual([0xa4, 0x83, 0xe7, 0x01, 0x02, 0x03]);
  });

  it('refuses what isn’t a MAC address', () => {
    expect(() => magicPacket('a4:83:e7')).toThrow();
  });
});

describe('the same-subnet rule', () => {
  it('same network: yes; another one: no', () => {
    expect(sameSubnet(laptopHome, mini)).toBe(true);
    expect(sameSubnet(laptopCafe, mini)).toBe(false);
    // Both masks must agree: a /16 here doesn't make a /24 there the same network.
    expect(sameSubnet({ ...laptopHome, address: '192.168.2.5', netmask: '255.255.0.0' }, mini)).toBe(false);
    // A host route says nothing.
    expect(sameSubnet({ ...laptopHome, netmask: '255.255.255.255' }, mini)).toBe(false);
  });

  it('sends to the subnet’s broadcast address', () => {
    expect(broadcastOf(mini)).toBe('192.168.1.255');
    expect(broadcastOf(laptopCafe)).toBe('10.0.255.255');
  });

  it('targets only the computer’s interfaces on a network this device is on, once each', () => {
    const wifi: WakeNic = { mac: 'a4:83:e7:09:09:09', address: '172.16.0.3', netmask: '255.255.255.0' };
    expect(wakeTargets([laptopHome], [mini, wifi, mini])).toEqual([{ mac: mini.mac, broadcast: '192.168.1.255' }]);
    expect(wakeTargets([laptopCafe], [mini, wifi])).toEqual([]);
  });
});

describe('waking', () => {
  it('sends the packet on the same network, and nothing off it', async () => {
    const sent: { bytes: number; to: string }[] = [];
    const send = async (packet: Buffer, to: string): Promise<void> => void sent.push({ bytes: packet.length, to });
    expect(await wakeOnLan([mini], [laptopHome], send)).toBe(true);
    expect(sent).toEqual([{ bytes: 102, to: '192.168.1.255' }]);
    expect(await wakeOnLan([mini], [laptopCafe], send)).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('a failed send is said as not woken', async () => {
    expect(await wakeOnLan([mini], [laptopHome], async () => Promise.reject(new Error('no route')))).toBe(false);
  });
});

describe('a computer’s info', () => {
  const base = { at: 1, cpus: 8, loadPerCore: 0.1, memory: { freeGB: 1, totalGB: 2 }, agentsRunning: 0, runtimes: [], gh: 'missing', mcp: [], projects: [] };

  it('carries its MAC addresses, and an older computer’s reads as none', () => {
    expect(MachineInfo.parse({ ...base, nics: [mini] }).nics).toEqual([mini]);
    expect(MachineInfo.parse(base).nics ?? []).toEqual([]);
    // One it can't read is left out, not the whole info.
    expect(MachineInfo.parse({ ...base, nics: [mini, { mac: 'nope' }] }).nics).toEqual([mini]);
  });

  it('this device’s interfaces: IPv4 with a real MAC only', () => {
    const nics = nicsHere({
      lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: null }],
      en0: [
        { address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: '3C:22:FB:AA:BB:CC', internal: false, cidr: null },
        { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '3c:22:fb:aa:bb:cc', internal: false, cidr: null, scopeid: 4 },
      ],
      utun0: [{ address: '100.64.0.2', netmask: '255.255.255.255', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: null }],
    });
    expect(nics).toEqual([laptopHome]);
  });
});

describe('reaching a computer that sleeps', () => {
  const setup = (wake: WakeNic[] | undefined, woken: boolean) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-wake-'));
    const calls: (readonly WakeNic[])[] = [];
    const mac = new Machines({
      dir,
      identity: generateIdentity(),
      devices: new DeviceBook(path.join(dir, 'devices.json')),
      node: () => Promise.reject(new Error('no network in this test')),
      address: () => '00',
      relayUrl: () => undefined,
      name: () => 'MacBook',
      version: '0.9.0',
      removePhone: () => undefined,
      wake: async (nics) => (calls.push(nics), woken),
      wakeRetryMs: [0, 0, 0],
    });
    const boxKeys = deviceKeys(newSeed());
    const cert = mac.set.issue({ device: hex(boxKeys.device.publicKey), link: hex(boxKeys.link.publicKey), box: hex(boxKeys.box.publicKey), name: 'mini', platform: 'macos', role: 'computer' });
    mac.set.add(cert);
    mac.book.add({ cert, address: 'ab'.repeat(32), relays: [], name: 'mini', pairedAt: 1, ...(wake ? { wake } : {}) });
    const id = deviceId(cert);
    return { mac, id, calls };
  };

  it('wakes it on the same network, then asks again until it answers', async () => {
    const { mac, id, calls } = setup([mini], true);
    const asks = vi.spyOn(mac as unknown as { syncWith: () => Promise<boolean> }, 'syncWith').mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await mac.reach(id)).toBe(true);
    expect(calls).toEqual([[mini]]);
    expect(asks).toHaveBeenCalledTimes(3);
  });

  it('off its network nothing is woken, and it isn’t asked again', async () => {
    const { mac, id, calls } = setup([mini], false);
    const asks = vi.spyOn(mac as unknown as { syncWith: () => Promise<boolean> }, 'syncWith').mockResolvedValue(false);
    expect(await mac.reach(id)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(asks).toHaveBeenCalledTimes(1);
  });

  it('a computer that never said its interfaces (an older one) is asked once, as before', async () => {
    const { mac, id, calls } = setup(undefined, true);
    vi.spyOn(mac as unknown as { syncWith: () => Promise<boolean> }, 'syncWith').mockResolvedValue(false);
    expect(await mac.reach(id)).toBe(false);
    expect(calls).toEqual([]);
  });
});
