import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HARDWARE_FILE, checkCopy, copyViewOf, keepHere, startUnlessCopied } from '../src/machines/copy-check.js';
import { type HardwareReaders, hardwareId, hardwareMark } from '../src/machines/hardware.js';

/** BLG-1328: a copied ~/.beluga is caught at start and never goes online as a second you. */

const MAC_A = hardwareMark('6F1A2B3C-0000-4000-8000-00000000000A');
const MAC_B = hardwareMark('6F1A2B3C-0000-4000-8000-00000000000B');
const home = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-copy-'));

const readers = (over: Partial<HardwareReaders>): HardwareReaders => ({ platform: 'darwin', run: () => undefined, read: () => undefined, exists: () => false, ...over });

describe('this computer’s hardware id', () => {
  it('a Mac’s IOPlatformUUID', () => {
    const out = '+-o J316sAP  <class IOPlatformExpertDevice>\n    "IOPlatformSerialNumber" = "X"\n    "IOPlatformUUID" = "6f1a2b3c-0000-4000-8000-00000000000a"\n';
    expect(hardwareId(readers({ run: (cmd) => (cmd.endsWith('ioreg') ? out : undefined) }))).toBe('6F1A2B3C-0000-4000-8000-00000000000A');
  });

  it('Linux’s machine-id, but nothing in a container', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(hardwareId(readers({ platform: 'linux', read: (f) => (f === '/etc/machine-id' ? `${id}\n` : undefined) }))).toBe(id);
    expect(hardwareId(readers({ platform: 'linux', read: () => id, exists: (f) => f === '/.dockerenv' }))).toBeUndefined();
  });

  it('Windows’ MachineGuid', () => {
    const out = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ABCDEF01-2345-6789-ABCD-EF0123456789\r\n';
    expect(hardwareId(readers({ platform: 'win32', run: () => out }))).toBe('abcdef01-2345-6789-abcd-ef0123456789');
  });

  it('nothing when the system won’t say', () => {
    expect(hardwareId(readers({}))).toBeUndefined();
  });

  it('only a hash of it is kept', () => {
    expect(MAC_A).toMatch(/^[0-9a-f]{32}$/);
    expect(MAC_A).not.toContain('6F1A2B3C');
  });
});

describe('a copied ~/.beluga', () => {
  it('a first start writes this hardware down; the same computer is never a copy', () => {
    const dir = home();
    expect(checkCopy(dir, MAC_A, 1000)).toEqual({ copied: false });
    expect(JSON.parse(readFileSync(path.join(dir, HARDWARE_FILE), 'utf8'))).toEqual({ v: 1, mark: MAC_A, since: 1000 });
    expect(checkCopy(dir, MAC_A)).toEqual({ copied: false });
  });

  it('is found when the hardware id changed', () => {
    const dir = home();
    checkCopy(dir, MAC_A, 1000);
    expect(checkCopy(dir, MAC_B)).toEqual({ copied: true, since: 1000 });
  });

  it('nothing is checked without a hardware id', () => {
    const dir = home();
    checkCopy(dir, MAC_A);
    expect(checkCopy(dir, undefined)).toEqual({ copied: false });
  });
});

describe('at start', () => {
  const start = (dir: string, mark: string) => {
    const session = {};
    const seen = { online: 0, gate: [] as (string | undefined)[], said: [] as string[] };
    const check = startUnlessCopied({
      session,
      dir,
      mark,
      from: 'Kayra’s MacBook Pro',
      gate: (why) => void seen.gate.push(why),
      online: () => void seen.online++,
      say: (w) => void seen.said.push(w),
    });
    return { session, seen, check };
  };

  it('the computer it was made on goes online at once', () => {
    const dir = home();
    checkCopy(dir, MAC_A);
    const { seen, check } = start(dir, MAC_A);
    expect(check.copied).toBe(false);
    expect(seen).toEqual({ online: 1, gate: [], said: [] });
  });

  it('a copy on other hardware stays offline as you: the network gate closed, the companion not started, and it says why', () => {
    const dir = home();
    checkCopy(dir, MAC_A, 1000);
    const { session, seen, check } = start(dir, MAC_B);
    expect(check.copied).toBe(true);
    expect(seen.online).toBe(0);
    expect(seen.gate).toHaveLength(1);
    expect(seen.gate[0]).toContain('copied from Kayra’s MacBook Pro');
    expect(seen.said[0]).toContain('never a second you on the network');
    expect(copyViewOf(session)).toEqual({ copied: true, since: 1000, from: 'Kayra’s MacBook Pro' });
    // Every later start of the copy is held too, until you choose.
    expect(start(dir, MAC_B).seen.online).toBe(0);
  });

  it('This Mac Is Me: the gate opens, it goes online, and the next start is no copy', () => {
    const dir = home();
    checkCopy(dir, MAC_A);
    const { session, seen } = start(dir, MAC_B);
    expect(keepHere(session, dir, MAC_B)).toEqual({ copied: false });
    expect(seen.online).toBe(1);
    expect(seen.gate.at(-1)).toBeUndefined();
    expect(copyViewOf(session)).toEqual({ copied: false });
    expect(checkCopy(dir, MAC_B)).toEqual({ copied: false });
    // Said twice, it does nothing more.
    keepHere(session, dir, MAC_B);
    expect(seen.online).toBe(1);
  });
});
