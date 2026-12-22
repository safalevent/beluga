import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { type ServerBuild, type UpdateStatus, type UpdateStep, UPDATE_CHUNK_BYTES, buildOf } from '../shared/factory-update.js';

/**
 * On the admin's Mac (BLG-1651): the Linux server files `npm run build:pre` made (pre-out/, or
 * build-server's server-out/) in this Mac's projects and their worktrees, and sending one to a factory
 * in pieces over its link. Only a file from that list is ever read and sent, with the install.sh
 * build-server put beside it.
 */

const FOLDERS = ['pre-out', 'server-out'];
const MAX_BUILDS = 8;

/** The server files in these folders' pre-out/ and server-out/, newest first. */
export function serverBuilds(roots: readonly string[]): ServerBuild[] {
  const found = new Map<string, ServerBuild>();
  for (const root of new Set(roots)) {
    for (const sub of FOLDERS) {
      const dir = path.join(root, sub);
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const kind = buildOf(name);
        const file = path.join(dir, name);
        if (!kind || !existsSync(path.join(dir, 'install.sh'))) continue;
        try {
          const st = statSync(file);
          if (st.isFile()) found.set(file, { path: file, name, size: st.size, at: st.mtimeMs, ...kind });
        } catch {
          // Gone meanwhile.
        }
      }
    }
  }
  return [...found.values()].sort((a, b) => b.at - a.at).slice(0, MAX_BUILDS);
}

export type FactoryCaller = (step: UpdateStep) => Promise<unknown>;

/** How sending to each factory stands, while it goes and after it failed. */
const sending = new Map<string, UpdateStatus>();

export const sendingTo = (factoryId: string): UpdateStatus | undefined => sending.get(factoryId);

/**
 * Send one of `builds` to the factory and have it installed there. Resolves at once (the sheet asks
 * `status`); the pieces go one after another.
 */
export function sendBuild(factoryId: string, file: string, builds: readonly ServerBuild[], call: FactoryCaller): UpdateStatus {
  const build = builds.find((b) => b.path === file);
  if (!build) throw new Error('That file isn’t a server build made on this computer. Run `npm run build:pre` first.');
  if (sending.get(factoryId)?.state === 'sending') throw new Error('A file is on its way there already.');
  const started: UpdateStatus = { state: 'sending', words: `Sending ${build.name}…`, progress: 0 };
  sending.set(factoryId, started);
  void go(factoryId, build, call).then(
    (done) => (done ? sending.delete(factoryId) : undefined),
    (err: unknown) => sending.set(factoryId, { state: 'failed', words: `It didn’t get there: ${err instanceof Error ? err.message : String(err)}` }),
  );
  return started;
}

async function go(factoryId: string, build: ServerBuild, call: FactoryCaller): Promise<boolean> {
  const installer = readFileSync(path.join(path.dirname(build.path), 'install.sh'), 'utf8');
  const sha256 = createHash('sha256').update(readFileSync(build.path)).digest('hex');
  const { id } = (await call({ kind: 'begin', name: build.name, size: build.size, sha256, installer })) as { id: string };
  const fh = await open(build.path, 'r');
  try {
    const buf = Buffer.alloc(UPDATE_CHUNK_BYTES);
    for (let offset = 0; offset < build.size; ) {
      const { bytesRead } = await fh.read(buf, 0, UPDATE_CHUNK_BYTES, offset);
      if (bytesRead <= 0) throw new Error('The file got shorter while it was sent.');
      await call({ kind: 'chunk', id, offset, data: buf.subarray(0, bytesRead).toString('base64') });
      offset += bytesRead;
      sending.set(factoryId, { state: 'sending', words: `Sending ${build.name}…`, progress: offset / build.size });
    }
  } finally {
    await fh.close();
  }
  await call({ kind: 'finish', id });
  return true;
}
