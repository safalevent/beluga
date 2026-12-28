import os from 'node:os';
import { describe, expect, it } from 'vitest';
import type { ExecBytesResult, ExecResult, SystemPort } from '../src/core/gateway/device.js';
import { parseDevices } from '../src/companion/phone-adb.js';
import { AnnexBSplitter } from '../src/companion/phone-video.js';
import { LINK_PACKAGE, LINK_SERVICE, PhoneControl, type PhoneLinkHandle, type PhoneTouch, withLinkService } from '../src/companion/phone-control.js';
import { DeviceBook, type DeviceRecord } from '../src/companion/devices.js';
import { type DeviceCert, type PhoneControl as PhoneControlState, type PhoneOp } from '../src/companion/protocol.js';
import { mkdtempSync } from 'node:fs';
import path from 'node:path';

/** A fake adb: exec/execBytes answer from scripted matchers (first whose args match the join). */
function fakeSys(script: Array<{ match: RegExp; out?: string; code?: number; bytes?: Buffer }>): { sys: SystemPort; calls: string[] } {
  const calls: string[] = [];
  const answer = (args: readonly string[]): { out: string; code: number; bytes?: Buffer } => {
    const line = args.join(' ');
    calls.push(line);
    const hit = script.find((s) => s.match.test(line));
    return { out: hit?.out ?? '', code: hit?.code ?? 0, ...(hit?.bytes ? { bytes: hit.bytes } : {}) };
  };
  const sys: SystemPort = {
    exec: (_cmd, args): Promise<ExecResult> => {
      const a = answer(args);
      return Promise.resolve({ code: a.code, stdout: a.out, stderr: '' });
    },
    execBytes: (_cmd, args): Promise<ExecBytesResult> => {
      const a = answer(args);
      return Promise.resolve({ code: a.code, stdout: a.bytes ?? Buffer.from(a.out), stderr: Buffer.alloc(0) });
    },
    readdir: () => Promise.resolve([]),
    os: { ...os, homedir: () => '/Users/test' },
  };
  return { sys, calls };
}

function cert(device: string, platform: 'android' | 'ios' = 'android'): DeviceCert {
  return { v: 1, owner: 'me', ownerKey: 'k', device: device.padEnd(64, '0'), link: device.padEnd(64, '1'), box: device.padEnd(64, '2'), name: 'Test Phone', platform, issuedAt: 1, sig: 's' };
}

function book(records: DeviceRecord[]): DeviceBook {
  const b = new DeviceBook(path.join(mkdtempSync(path.join(os.tmpdir(), 'dev-')), 'devices.json'));
  for (const r of records) (b as unknown as { list: DeviceRecord[]; save(x: readonly DeviceRecord[]): void }).save([...(b.all()), r]);
  return b;
}

const control = (over: Partial<PhoneControlState> = {}): PhoneControlState => ({
  allowed: true,
  accessibility: true,
  screenshots: true,
  adb: { on: false },
  device: { model: 'Pixel 9', manufacturer: 'Google', android: '15', sdk: 35, w: 1080, h: 2400 },
  ...over,
});

/** A fake link whose requests record the op and return a scripted value. */
function fakeLink(id: string, state: PhoneControlState | undefined, onReq?: (op: PhoneOp, args: Record<string, unknown>) => unknown): PhoneLinkHandle & { reqs: Array<{ op: string }> } {
  const reqs: Array<{ op: string }> = [];
  return {
    deviceId: id,
    control: state,
    reqs,
    request: (op, args) => {
      reqs.push({ op });
      return Promise.resolve(onReq?.(op, args) ?? {});
    },
    openTunnel: () => ({ send: () => {}, ack: () => {}, close: () => {} }),
  };
}

describe('phone-adb', () => {
  it('parses `adb devices -l`, telling USB from Wi-Fi', () => {
    const out = 'List of devices attached\nR5CX12 device usb:1-1 product:x\n192.168.1.5:5555 device\n';
    const list = parseDevices(out);
    expect(list).toEqual([
      { serial: 'R5CX12', state: 'device', usb: true },
      { serial: '192.168.1.5:5555', state: 'device', usb: false },
    ]);
  });
});

describe('PhoneControl routes', () => {
  const id = 'aa';
  const device: DeviceRecord = { cert: cert(id), pairedAt: 1, use: 'use' };

  it('reaches Wireless debugging only through the link, never straight to an address on the network (BLG-187)', async () => {
    const { sys, calls } = fakeSys([
      { match: /devices -l/, out: 'List\n' },
      { match: /connect 127\.0\.0\.1:\d+/, out: 'connected to 127.0.0.1' },
    ]);
    const link = fakeLink(id.padEnd(16, '0'), control({ adb: { on: true, port: 40000 }, wifi: { ip: '192.168.1.9' } }));
    const ctl = new PhoneControl({ sys, devices: book([device]), link: () => link, onChange: () => {}, adbPath: '/fake/adb' });
    const r = await ctl.reach(id.padEnd(16, '0'));
    ctl.stop();
    expect(r?.route).toBe('link');
    expect(r?.adb?.serial).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(calls.some((c) => /192\.168\.1\.9/.test(c))).toBe(false);
  });

  it('is off (no reach) until the phone is turned on', async () => {
    const { sys } = fakeSys([]);
    const off: DeviceRecord = { cert: cert(id), pairedAt: 1, use: 'off' };
    const link = fakeLink(id.padEnd(16, '0'), control());
    const ctl = new PhoneControl({ sys, devices: book([off]), link: () => link, onChange: () => {}, adbPath: '/fake/adb' });
    await expect(ctl.screenshot(id.padEnd(16, '0'))).rejects.toThrow(/off for your agent/);
  });
});

describe('PhoneControl operations', () => {
  const id = 'bb'.padEnd(16, '0');
  const device: DeviceRecord = { cert: cert('bb'), pairedAt: 1, use: 'use' };

  it('refuses a shell command when only the Accessibility service is there', async () => {
    const { sys } = fakeSys([{ match: /version/, code: 1 }]);
    const link = fakeLink(id, control());
    const ctl = new PhoneControl({ sys, devices: book([device]), link: () => link, onChange: () => {}, home: '/nope' });
    await expect(ctl.shell(id, 'ls')).rejects.toThrow(/Wireless debugging/);
  });
});

// ---- BLG-185/186/187: video over adb, quick taps, Claude's touches, Wi-Fi debugging found by name

/** Annex B units: a start code (4-byte for parameter sets, 3-byte for pictures, as encoders write them) and the unit. */
const unit = (bytes: number[], long = false): number[] => [...(long ? [0, 0, 0, 1] : [0, 0, 1]), ...bytes];
const SPS_U = [0x67, 0x42, 0xc0, 0x1f, 0xda];
const PPS_U = [0x68, 0xce, 0x3c, 0x80];
// A key picture and a following one (first_mb_in_slice 0: the byte after the header has its top bit set).
const IDR_U = [0x65, 0x88, 0x84, 0x21, 0x10];
const P_U = [0x41, 0x9a, 0x22, 0x33];

describe('the mirror over adb plays video (BLG-185)', () => {
  it('cuts a screenrecord stream into pictures, the SPS/PPS ahead of each key frame, whatever the chunks', async () => {
    const pieces: Array<{ bytes: number[]; key: boolean }> = [];
    const split = new AnnexBSplitter((bytes, key) => pieces.push({ bytes: [...bytes], key }), 20);
    const stream = Buffer.from([...unit(SPS_U, true), ...unit(PPS_U, true), ...unit(IDR_U), ...unit(P_U), ...unit(P_U)]);
    // In awkward pieces, as adb hands them over.
    for (const at of [3, 9, 17, 22]) split.push(stream.subarray([0, 3, 9, 17, 22].at([3, 9, 17, 22].indexOf(at))!, at));
    split.push(stream.subarray(22));
    await new Promise((r) => setTimeout(r, 60));
    expect(pieces.map((p) => p.key)).toEqual([true, false, false]);
    expect(pieces[0]!.bytes).toEqual([...unit(SPS_U, true), ...unit(PPS_U, true), ...unit(IDR_U)]);
    // The last picture isn't held back until the screen changes again: a pause lets it go.
    expect(pieces[2]!.bytes).toEqual(unit(P_U));
    split.close();
  });

  const id = 'ff'.padEnd(16, '0');
  const device: DeviceRecord = { cert: cert('ff'), pairedAt: 1, use: 'use' };

  it('shows the mirrors what Claude does, and counts the phone busy a while', async () => {
    const { sys } = fakeSys([{ match: /version/, code: 1 }]);
    const link = fakeLink(id, control());
    let changes = 0;
    const devices = book([device]);
    const ctl = new PhoneControl({ sys, devices, link: () => link, onChange: () => void changes++, home: '/nope' });
    const seen: PhoneTouch[] = [];
    const off = ctl.onTouch(id, (t) => seen.push(t));
    const kit = ctl.toolsFor()!;
    expect(ctl.controlView(id).busy).toBeUndefined();
    await kit.tools.tap({ x: 100, y: 200 });
    await kit.tools.swipe({ x1: 1, y1: 2, x2: 3, y2: 4 });
    await kit.tools.type({ text: 'secret' });
    await kit.tools.key('back');
    expect(seen).toEqual([{ op: 'tap', x: 100, y: 200 }, { op: 'swipe', x: 1, y: 2, x2: 3, y2: 4 }, { op: 'type' }, { op: 'key', what: 'back' }]);
    expect(JSON.stringify(seen)).not.toContain('secret');
    expect(ctl.controlView(id).busy).toBe(true);
    expect(changes).toBeGreaterThan(0);
    off();
  });
});

describe('Wireless debugging, safely (BLG-187)', () => {
  const id = 'ab'.padEnd(16, '0');
  const device: DeviceRecord = { cert: cert('ab'), pairedAt: 1, use: 'use' };

  it('the phone’s Stop cuts every route, adb’s too, and holds while its app is away', async () => {
    const { sys } = fakeSys([{ match: /devices -l/, out: 'List\nR5CX72 device usb:1-1\n' }]);
    let link: PhoneLinkHandle | undefined = fakeLink(id, control({ allowed: false }));
    const devices = book([device]);
    const ctl = new PhoneControl({ sys, devices, link: () => link, onChange: () => {}, adbPath: '/fake/adb' });
    expect(await ctl.reach(id)).toBeUndefined();
    await expect(ctl.tap(id, { x: 1, y: 2 })).rejects.toThrow(/said Stop/);
    ctl.touched(id);
    expect(devices.get(id)?.stopped).toBe(true);
    // Its app goes away: still no, even with the cable in.
    link = undefined;
    expect(await ctl.reach(id)).toBeUndefined();
    expect(ctl.controlView(id).routes).toEqual([]);
    // It says yes again.
    link = fakeLink(id, control());
    ctl.touched(id);
    expect(devices.get(id)?.stopped).toBe(false);
    expect((await ctl.reach(id))?.route).toBe('usb');
  });

  // BLG-189: straight over the Wi-Fi only once the phone proves it's the one there; else through the link.
  const wifiState = control({ adb: { on: true, port: 40000 }, wifi: { ip: '192.168.1.9' } });
  /** A link whose phone keeps the one-time code it's sent (as the app does), and a device at the address that may or may not be it. */
  function proofKit(at: 'phone' | 'impostor' | 'nobody', proofs = true) {
    let kept = '';
    const base = fakeLink(id, wifiState, (op, args) => {
      if (op !== 'proof') return {};
      kept = String(args.nonce);
      return { path: '/storage/emulated/0/Android/data/sh.ratel.beluga/files/beluga-proof' };
    });
    const link: PhoneLinkHandle = { ...base, proofs };
    const { sys, calls } = fakeSys([
      { match: /devices -l/, out: 'List\n' },
      { match: /connect 192\.168\.1\.9:40000/, out: at === 'nobody' ? 'failed to connect to 192.168.1.9:40000: Operation timed out' : 'connected to 192.168.1.9:40000' },
      { match: /connect 127\.0\.0\.1:\d+/, out: 'connected to 127.0.0.1' },
    ]);
    const exec = sys.exec;
    sys.exec = (cmd, args, t) => {
      if (!args.join(' ').includes('shell cat')) return exec(cmd, args, t);
      calls.push(args.join(' '));
      return Promise.resolve({ code: 0, stdout: at === 'phone' ? `${kept}\n` : 'something else\n', stderr: '' });
    };
    return { link, sys, calls };
  }

  it('never uses a device at that address that can’t read the code back: the link instead', async () => {
    const { link, sys, calls } = proofKit('impostor');
    const ctl = new PhoneControl({ sys, devices: book([device]), link: () => link, onChange: () => {}, adbPath: '/fake/adb' });
    const r = await ctl.reach(id);
    ctl.stop();
    expect(r?.route).toBe('link');
    expect(calls.some((c) => /disconnect 192\.168\.1\.9:40000/.test(c))).toBe(true);
  });

  it('an app that can’t prove itself is only ever reached through the link', async () => {
    const { link, sys, calls } = proofKit('phone', false);
    const ctl = new PhoneControl({ sys, devices: book([device]), link: () => link, onChange: () => {}, adbPath: '/fake/adb' });
    expect((await ctl.reach(id))?.route).toBe('link');
    ctl.stop();
    expect(calls.some((c) => /192\.168\.1\.9/.test(c))).toBe(false);
  });

  it('gives Claude’s Bash adb only at Full (it’s a shell on the phone)', () => {
    const { sys } = fakeSys([]);
    const use = new PhoneControl({ sys, devices: book([device]), link: () => fakeLink(id, control()), onChange: () => {}, adbPath: '/opt/sdk/platform-tools/adb' });
    expect(use.runEnv()).toEqual({});
    const full = new PhoneControl({ sys, devices: book([{ ...device, use: 'full' }]), link: () => fakeLink(id, control()), onChange: () => {}, adbPath: '/opt/sdk/platform-tools/adb' });
    expect(full.runEnv().PATH?.startsWith('/opt/sdk/platform-tools')).toBe(true);
    use.stop();
    full.stop();
  });
});

describe('a phone on the cable (BLG-190)', () => {
  const ioreg = [
    '+-o Root  <class IORegistryEntry, id 0x100000100, retain 25>',
    '  +-o USB3.1 Hub@01100000  <class IOUSBHostDevice, id 0x1000, registered>',
    '  |   "idVendor" = 3034',
    '  |   "USB Product Name" = "USB3.1 Hub"',
    '  +-o SAMSUNG_Android@01120000  <class IOUSBHostDevice, id 0x2000, registered>',
    '      "idVendor" = 1256',
    '      "USB Product Name" = "SAMSUNG_Android"',
    '      "USB Vendor Name" = "SAMSUNG"',
    '      "USB Serial Number" = "R5CX72"',
  ].join('\n');
  const id = 'cb'.padEnd(16, '0');
  const record = (name: string): DeviceRecord => ({ cert: { ...cert('cb'), name }, pairedAt: 1, use: 'use' });

  it('offers to pair over the cable when Beluga is on it but it isn’t paired here, and opens the pairing on the phone', async () => {
    const script = [
      { match: /-p IOUSB/, out: ioreg },
      { match: /devices -l/, out: 'List of devices attached\nR5CX72 device usb:1-1 product:x model:SM_S926B\n' },
      { match: /pm path sh\.ratel\.beluga/, out: 'package:/data/app/sh.ratel.beluga/base.apk\nSad Printer\n' },
    ];
    const fresh = fakeSys(script);
    const ctl = new PhoneControl({ sys: fresh.sys, devices: book([]), link: () => undefined, onChange: () => {}, adbPath: '/fake/adb' });
    expect(await ctl.scanCable()).toEqual({ state: 'ready', name: 'Sad Printer', canPair: true });
    await ctl.openPairingOnCable('beluga://device#AbCdEfGhIjKlMnOpQrStUv?r=wss%3A%2F%2Fx.trycloudflare.com');
    expect(fresh.calls.some((l) => l.includes("shell am start -a android.intent.action.VIEW -d 'beluga://device#AbCdEfGhIjKlMnOpQrStUv?r=wss%3A%2F%2Fx.trycloudflare.com' sh.ratel.beluga"))).toBe(true);
    await expect(ctl.openPairingOnCable("beluga://device#x'; reboot; '")).rejects.toThrow(/Not a pairing link/);
    // Already paired with this Mac (its name): nothing to offer.
    const paired = fakeSys(script);
    const known = new PhoneControl({ sys: paired.sys, devices: book([record('Sad Printer')]), link: () => undefined, onChange: () => {}, adbPath: '/fake/adb' });
    expect(await known.scanCable()).toEqual({ state: 'ready', name: 'Sad Printer' });
    // Its Settings › Phone knows it's on the cable, so Set Up Beluga Link can be pressed.
    expect(known.controlView(id).usb).toBe(true);
    const other = new PhoneControl({ sys: paired.sys, devices: book([record('Other Phone')]), link: () => undefined, onChange: () => {}, adbPath: '/fake/adb' });
    await other.scanCable();
    expect(other.controlView(id).usb).toBe(false);
  });
});

describe('Beluga Link from the Mac (BLG-391)', () => {
  const id = 'bb'.padEnd(16, '0');
  const device: DeviceRecord = { cert: cert('bb'), pairedAt: 1, use: 'use' };

  it('adds Link to the Accessibility services on, keeps the others, and drops Beluga’s own from before 1.6.0', () => {
    expect(withLinkService('null')).toBe(LINK_SERVICE);
    expect(withLinkService('')).toBe(LINK_SERVICE);
    expect(withLinkService('com.a/.Svc:sh.ratel.beluga/sh.ratel.beluga.control.BelugaAccessibilityService')).toBe(`com.a/.Svc:${LINK_SERVICE}`);
    expect(withLinkService(`com.a/com.a.Svc$Inner:${LINK_SERVICE}`)).toBe(`com.a/com.a.Svc$Inner:${LINK_SERVICE}`);
    expect(() => withLinkService("com.a/.Svc';reboot")).toThrow(/can’t safely rewrite/);
  });

  it('replaces a Link signed with another key than the app (BLG-430)', async () => {
    let tries = 0;
    const { sys, calls } = fakeSys([
      { match: /devices -l/, out: 'List\nR5CX12 device usb:1-1\n' },
      { match: /pm list packages/, out: `package:${LINK_PACKAGE}\n` },
      { match: new RegExp(`dumpsys package ${LINK_PACKAGE.replace(/\./g, '\\.')}$`), out: 'signatures:[aaaa1111]\n' },
      { match: /dumpsys package sh\.ratel\.beluga$/, out: 'signatures:[bbbb2222]\n' },
      { match: /install -r --user 0/, get out() { return tries++ === 0 ? 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]\n' : 'Success\n'; } },
      { match: /settings get secure enabled_accessibility_services/, out: `${LINK_SERVICE}\n` },
    ]);
    const ctl = new PhoneControl({ sys, devices: book([device]), link: () => fakeLink(id, control({ accessibility: false })), onChange: () => {}, adbPath: '/fake/adb' });
    const got: string[] = [];
    await ctl.setUpLink(id, async (to) => void got.push(to));
    expect(got).toHaveLength(1);
    expect(calls.some((c) => c.includes(`pm uninstall --user 0 ${LINK_PACKAGE}`))).toBe(true);
    expect(calls.filter((c) => /install -r --user 0/.test(c))).toHaveLength(2);
  });
});
