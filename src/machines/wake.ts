import { createSocket } from 'node:dgram';
import os from 'node:os';
import { z } from 'zod';

/**
 * Wake a sleeping computer of yours on the same network (BLG-1332). A computer says its network
 * interfaces in its info (info.ts `nics`: MAC address, IPv4 address and netmask); your app keeps
 * them with the computer (book.ts). Before reach gives up on one that doesn't answer, it sends a
 * Wake-on-LAN magic packet (UDP broadcast, port 9) to each interface on a subnet this device is on
 * too, then asks again. Off that network nothing is sent. A Mac wakes for it with "Wake for network
 * access" on (System Settings › Energy), as Macs are by default on power.
 */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MAC = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;

export const WakeNic = z.object({
  mac: z.string().toLowerCase().regex(MAC),
  address: z.string().regex(IPV4),
  netmask: z.string().regex(IPV4),
});
export type WakeNic = z.infer<typeof WakeNic>;

const octets = (ip: string): number[] | undefined => {
  const m = IPV4.exec(ip);
  if (!m) return undefined;
  const parts = m.slice(1, 5).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? parts : undefined;
};
const toInt = (parts: readonly number[]): number => ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
const toIp = (n: number): string => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** Whether two interfaces are on the same subnet (each by its own mask: both must agree). */
export function sameSubnet(a: WakeNic, b: WakeNic): boolean {
  const [ia, ma, ib, mb] = [octets(a.address), octets(a.netmask), octets(b.address), octets(b.netmask)];
  if (!ia || !ma || !ib || !mb) return false;
  const maskA = toInt(ma);
  const maskB = toInt(mb);
  // A host route (/32) or no mask says nothing about a shared network.
  if (maskA === 0 || maskB === 0 || maskA === 0xffffffff || maskB === 0xffffffff) return false;
  return ((toInt(ia) & maskA) >>> 0) === ((toInt(ib) & maskA) >>> 0) && ((toInt(ia) & maskB) >>> 0) === ((toInt(ib) & maskB) >>> 0);
}

/** The subnet's broadcast address, where the magic packet goes. */
export function broadcastOf(nic: WakeNic): string {
  const ip = toInt(octets(nic.address)!);
  const mask = toInt(octets(nic.netmask)!);
  return toIp(((ip & mask) | (~mask >>> 0)) >>> 0);
}

/** The magic packet: six 0xFF bytes, then the MAC address sixteen times (102 bytes). */
export function magicPacket(mac: string): Buffer {
  if (!MAC.test(mac.toLowerCase())) throw new Error(`Not a MAC address: ${mac}`);
  const bytes = Buffer.from(mac.split(':').map((h) => parseInt(h, 16)));
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)]);
}

/** Where to send: each of the computer's interfaces on a subnet one of ours is on, once per MAC. */
export function wakeTargets(here: readonly WakeNic[], there: readonly WakeNic[]): { readonly mac: string; readonly broadcast: string }[] {
  const seen = new Set<string>();
  return there.flatMap((nic) => {
    const key = `${nic.mac}@${broadcastOf(nic)}`;
    if (seen.has(key) || !here.some((h) => sameSubnet(h, nic))) return [];
    seen.add(key);
    return [{ mac: nic.mac, broadcast: broadcastOf(nic) }];
  });
}

/** This device's IPv4 interfaces with a real MAC address, as `nics` says them. */
export function nicsHere(ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): WakeNic[] {
  return Object.values(ifaces)
    .flatMap((list) => list ?? [])
    .flatMap((i) => {
      if (i.family !== 'IPv4' || i.internal || i.mac === '00:00:00:00:00:00') return [];
      const parsed = WakeNic.safeParse({ mac: i.mac, address: i.address, netmask: i.netmask });
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, 8);
}

export const WOL_PORT = 9;

/** Send one magic packet to a broadcast address. */
export type SendWake = (packet: Buffer, broadcast: string) => Promise<void>;

export const sendWakeUdp: SendWake = (packet, broadcast) =>
  new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', (err) => {
      socket.close();
      reject(err);
    });
    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(packet, WOL_PORT, broadcast, (err) => {
        socket.close();
        if (err) reject(err);
        else resolve();
      });
    });
  });

/**
 * Wake a computer whose interfaces are `there`, when this device shares a subnet with one: resolves
 * true when a packet went out (then ask it again), false when it's on another network.
 */
export async function wakeOnLan(there: readonly WakeNic[], here: readonly WakeNic[] = nicsHere(), send: SendWake = sendWakeUdp): Promise<boolean> {
  const targets = wakeTargets(here, there);
  const sent = await Promise.all(targets.map((t) => send(magicPacket(t.mac), t.broadcast).then(() => true, () => false)));
  return sent.some(Boolean);
}

/** How long reach waits after waking, before each new ask (a Mac takes a few seconds to come up). */
export const WAKE_RETRY_MS: readonly number[] = [2_000, 3_000, 5_000, 5_000];
