import { mkdtempSync, rmSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkHost, forwardSpec, parseJoinLink } from '../src/cli/connect.js';

/** The fake is a `#!node` script: Windows can't start one (its real ssh is an .exe), so the tests that run it are for macOS and Linux. */
const WINDOWS = process.platform === 'win32';

let dir: string;
let ui: Server;
let webPort: number;
beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-connect-'));
  // The server's web port, here: the tunnel's far end.
  ui = createServer((_req, res) => res.end('beluga ui'));
  await new Promise<void>((resolve) => ui.listen(0, '127.0.0.1', resolve));
  webPort = (ui.address() as AddressInfo).port;
});
afterEach(async () => {
  await new Promise((resolve) => ui.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

describe('beluga connect (BLG-657)', () => {

  it('reads the join link, builds the forward, and never takes a host for an ssh option', () => {
    expect(parseJoinLink('Open this…\n\n  http://127.0.0.1:7777/join#abc_D-9\n')).toEqual({ target: { host: '127.0.0.1', port: 7777 }, secret: 'abc_D-9' });
    expect(parseJoinLink('  http://[::1]:7790/join#x')).toEqual({ target: { host: '::1', port: 7790 }, secret: 'x' });
    expect(parseJoinLink('Beluga isn’t running here.')).toBeUndefined();
    expect(forwardSpec(7777, { host: '127.0.0.1', port: 7777 })).toBe('127.0.0.1:7777:127.0.0.1:7777');
    expect(forwardSpec(8000, { host: '::1', port: 7790 })).toBe('127.0.0.1:8000:[::1]:7790');
    expect(checkHost(' kay@box ')).toBe('kay@box');
    expect(() => checkHost('-oProxyCommand=touch /tmp/x')).toThrow("isn't a host");
    expect(() => checkHost('box; rm')).toThrow("isn't a host");
    expect(() => checkHost('')).toThrow('Which computer?');
  });
});
