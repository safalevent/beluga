import { lstat, readdir } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * The ids of the Claude in Chrome extensions running on this computer. Each one keeps a socket here
 * (its native messaging host), and says its id when asked `get_bridge_identity`. Nothing else is
 * asked of it, and no Chrome profile is read. Older extensions don't answer: then no id is known.
 * Only what answers now counts, and nothing is remembered: an id seen here before may be another
 * computer's by now (a folder or a Chrome profile copied to a new computer, BLG-1789).
 */

const ANSWER_MS = 800;
const MAX_BYTES = 64 * 1024;
const ID = /^[A-Za-z0-9-]{1,64}$/;

const bridgeName = (): string => `claude-mcp-browser-bridge-${os.userInfo().username}`;

export async function localChromeIds(dir = path.join('/tmp', bridgeName())): Promise<readonly string[]> {
  const ids = await Promise.all((await sockets(dir)).map(identityAt));
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}

/** The sockets, only in a folder that is this user's alone (/tmp is everybody's). */
async function sockets(dir: string): Promise<string[]> {
  if (process.platform === 'win32') return [`\\\\.\\pipe\\${bridgeName()}`];
  try {
    const at = await lstat(dir);
    if (!at.isDirectory() || at.uid !== process.getuid?.() || (at.mode & 0o077) !== 0) return [];
    return (await readdir(dir)).filter((f) => f.endsWith('.sock')).map((f) => path.join(dir, f));
  } catch {
    return []; // no Chrome with the extension has run here
  }
}

/** One question and one answer, each a length (4 bytes, little-endian) and JSON. */
function identityAt(socket: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    let got = Buffer.alloc(0);
    const conn = net.connect(socket);
    const done = (id?: string): void => {
      clearTimeout(timer);
      conn.destroy();
      resolve(id);
    };
    const timer = setTimeout(() => done(), ANSWER_MS);
    conn.on('error', () => done());
    conn.on('close', () => done());
    conn.on('connect', () => {
      const ask = Buffer.from(JSON.stringify({ method: 'get_bridge_identity', params: {} }));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(ask.length);
      conn.write(Buffer.concat([size, ask]));
    });
    conn.on('data', (chunk: Buffer) => {
      got = Buffer.concat([got, chunk]);
      if (got.length > MAX_BYTES) return done();
      if (got.length < 4 || got.length < 4 + got.readUInt32LE(0)) return;
      done(idIn(got.subarray(4, 4 + got.readUInt32LE(0)).toString('utf8')));
    });
  });
}

function idIn(text: string): string | undefined {
  try {
    const id = (JSON.parse(text) as { result?: { bridge_device_id?: unknown } }).result?.bridge_device_id;
    return typeof id === 'string' && ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
