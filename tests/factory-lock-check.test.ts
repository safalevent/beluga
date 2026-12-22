import { describe, expect, it } from 'vitest';
import { type LockHost, factoryLockHarden } from '../src/cli/factory-lock.js';
import { type DeviceReading, HARDEN_STEPS, checkDevice, lockHealth, readDoorRules, readSs, readTailscaleSelf, readUfw, readUfwConf } from '../src/factory/lock-check.js';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const TS = { ips: ['100.64.0.1', 'fd7a:115c::1'], tagged: true };
const UFW_ON = { tool: 'ufw' as const, active: true, incoming: 'deny' as const, tailscaleIn: true, anywhere: ['41641/udp'] };

const reading = (over: Partial<DeviceReading> = {}): DeviceReading => ({ platform: 'linux', listeners: [], tailscale: TS, firewall: UFW_ON, now: NOW, ...over });

describe('the device check (fixed inputs)', () => {
  it('lists nothing on a clean device', () => {
    const clean = reading({ listeners: [{ address: '127.0.0.1', port: 7777 }, { address: '100.64.0.1', port: 22, process: 'sshd' }, { address: '0.0.0.0', port: 22, process: 'sshd' }] });
    // Port 22 on every network, but the firewall lets in only the tailnet: nothing to close.
    expect(checkDevice(clean)).toEqual([]);
  });

  it('lists each port listening beyond the tailnet with the one line that closes it', () => {
    const open = reading({
      firewall: { tool: 'ufw', active: false, tailscaleIn: false, anywhere: [] },
      listeners: [
        { address: '0.0.0.0', port: 22, process: 'sshd' },
        { address: '::', port: 8080, process: 'llama-server' },
        { address: '192.168.1.20', port: 5432, process: 'postgres' },
        { address: '127.0.0.53', port: 53 },
        { address: '100.64.0.1', port: 7643 },
      ],
    });
    const f = checkDevice(open);
    expect(f.map((x) => x.id)).toEqual(['port:22', 'port:5432', 'port:8080', 'firewall']);
    expect(f[0]!.what).toMatch(/ssh server.*port 22 on every network/);
    expect(f[0]!.line).toMatch(/ListenAddress 100\.64\.0\.1.*sshd_config.*sudo beluga factory lock harden/);
    expect(f[2]!.what).toMatch(/model server \(llama-server\).*8080/);
    expect(f[2]!.line).toMatch(/Start it on 100\.64\.0\.1/);
    expect(f[1]!.what).toMatch(/postgres listens on port 5432 on 192\.168\.1\.20/);
    expect(f[3]).toMatchObject({ level: 'bad', what: 'The firewall is off.', line: 'sudo beluga factory lock harden' });
  });

  it('flags a rule open to anywhere, Tailscale’s key expiry, an untagged machine, and Tailscale down', () => {
    const f = checkDevice(reading({ firewall: { ...UFW_ON, anywhere: ['22/tcp', '41641/udp'] }, listeners: [{ address: '0.0.0.0', port: 22, process: 'sshd' }], tailscale: { ips: TS.ips, tagged: false, keyExpiry: NOW + 5 * 86_400_000 } }));
    expect(f.map((x) => x.id)).toEqual(['port:22', 'key-expiry', 'tagged']);
    expect(f[0]!.line).toBe('sudo ufw delete allow 22/tcp');
    expect(f[1]).toMatchObject({ level: 'bad', what: expect.stringMatching(/expires in 5 days/) });
    const down = checkDevice(reading({ tailscale: undefined }));
    expect(down[0]).toMatchObject({ id: 'tailscale', level: 'bad', line: 'sudo tailscale up' });
    expect(lockHealth(down)).toEqual({ open: 0, down: true });
  });

  it('reads whether the tailnet’s access rules open the locked factory’s port', () => {
    const rule = (IP: string, First: number, Last: number, IPProto?: number[]) => ({ SrcIPs: ['100.64.0.9'], DstPorts: [{ IP, Ports: { First, Last } }], ...(IPProto ? { IPProto } : {}) });
    const open = (...rules: unknown[]) => readDoorRules(JSON.stringify({ PacketFilterRules: rules }), TS.ips, 7643);
    // Pings to every port and three ports over TCP: 7643 is closed.
    expect(open(rule('100.64.0.1', 0, 65535, [1]), rule('100.64.0.1', 22, 22, [6]), rule('100.64.0.1', 8081, 8081, [6]))).toBe(false);
    expect(open(rule('100.64.0.7', 0, 65535, [6]))).toBe(false);
    expect(open(rule('100.64.0.1/32', 7643, 7643, [6]))).toBe(true);
    expect(open(rule('*', 0, 65535))).toBe(true);
    expect(readDoorRules('{}', TS.ips, 7643)).toBeUndefined();
  });

  it('reads ss, tailscale and ufw as they print', () => {
    expect(readSs('LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=812,fd=3))\nLISTEN 0 511 [::]:8080 [::]:*\nLISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*\n')).toEqual([
      { address: '0.0.0.0', port: 22, process: 'sshd' },
      { address: '::', port: 8080 },
      { address: '127.0.0.53%lo', port: 53 },
    ]);
    expect(readTailscaleSelf(JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: ['100.64.0.1'], Tags: ['tag:factory'], KeyExpiry: '0001-01-01T00:00:00Z' } }))).toEqual({ ips: ['100.64.0.1'], tagged: true });
    const ufw = readUfw(`Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
New profiles: skip

To                         Action      From
--                         ------      ----
Anywhere on tailscale0     ALLOW IN    Anywhere
41641/udp                  ALLOW IN    Anywhere
22/tcp                     ALLOW IN    Anywhere
Anywhere (v6) on tailscale0 ALLOW IN    Anywhere (v6)
22/tcp (v6)                ALLOW IN    Anywhere (v6)
`);
    expect(ufw).toEqual({ tool: 'ufw', active: true, incoming: 'deny', tailscaleIn: true, anywhere: ['41641/udp', '22/tcp'] });
    expect(readUfw('ERROR: You need to be root to run this script')).toMatchObject({ tool: 'unknown' });
    expect(readUfwConf('ENABLED=yes\n', 'DEFAULT_INPUT_POLICY="DROP"\n')).toMatchObject({ tool: 'ufw', active: true, incoming: 'deny' });
  });
});

describe('beluga factory lock check and harden', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } };
  };
  const host = (over: Partial<LockHost> = {}): LockHost => ({ platform: 'linux', env: {}, isAdmin: () => true, session: () => ({ local: true, why: 'the device’s console (tty)' }), read: () => undefined, write: () => undefined, untrusted: () => undefined, now: () => NOW, ...over });

  it('harden is refused to an agent and without administrator rights, and runs nothing', async () => {
    const ran: string[][] = [];
    const deps = { read: async () => reading(), run: async (s: readonly string[]) => (ran.push([...s]), { code: 0, out: '', err: '' }) };
    const a = io();
    expect(await factoryLockHarden(a.io, async () => 'y', host({ env: { CLAUDECODE: '1' } }), deps)).toBe(1);
    expect(a.err.join('')).toMatch(/Refused: an agent.*sudo beluga factory lock harden/s);
    const b = io();
    expect(await factoryLockHarden(b.io, async () => 'y', host({ isAdmin: () => false }), deps)).toBe(1);
    expect(b.err.join('')).toMatch(/sudo beluga factory lock harden/);
    expect(ran).toEqual([]);
  });

  it('harden shows what it runs, asks, and runs only the firewall part', async () => {
    const ran: string[][] = [];
    const deps = { read: async () => reading({ firewall: { tool: 'ufw', active: false, tailscaleIn: false, anywhere: [] } }), run: async (s: readonly string[]) => (ran.push([...s]), { code: 0, out: '', err: '' }) };
    const no = io();
    expect(await factoryLockHarden(no.io, async () => '', host(), deps)).toBe(1);
    expect(no.out.join('')).toMatch(/ufw allow in on tailscale0[\s\S]*ufw --force enable[\s\S]*Nothing changed/);
    expect(ran).toEqual([]);
    expect(await factoryLockHarden(io().io, async () => 'y', host(), deps)).toBe(0);
    expect(ran).toEqual(HARDEN_STEPS.map((s) => [...s]));
    // Never with Tailscale down: that would leave nobody a way in.
    const down = io();
    expect(await factoryLockHarden(down.io, async () => 'y', host(), { ...deps, read: async () => reading({ tailscale: undefined }) })).toBe(1);
    expect(down.err.join('')).toMatch(/Tailscale isn’t running/);
    // Elsewhere: the check, with the lines to run by hand.
    const mac = io();
    expect(await factoryLockHarden(mac.io, async () => 'y', host({ platform: 'darwin' }), { ...deps, read: async () => reading({ platform: 'darwin', firewall: { tool: 'none' } }) })).toBe(1);
    expect(mac.out.join('')).toMatch(/only with ufw on Linux[\s\S]*System Settings › Network › Firewall/);
  });
});

