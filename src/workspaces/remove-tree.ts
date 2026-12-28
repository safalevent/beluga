import type { Worker } from 'node:worker_threads';
import { belugaEnv } from '../core/beluga-env.js';
import { startWorkerFile } from '../core/worker-file.js';
import { onDevDrive } from './dev-drive.js';
import type { RemoveAsk, RemoveDone } from './remove-tree-worker.js';

let worker: Worker | undefined;
let nextId = 0;
const waiting = new Map<number, { resolve(): void; reject(err: Error): void }>();

function start(): Worker {
  const w = startWorkerFile(import.meta.url, 'remove-tree-worker');
  let why = new Error('The thread that deletes folders stopped');
  w.on('message', ({ id, error }: RemoveDone) => {
    const asked = waiting.get(id);
    waiting.delete(id);
    if (!waiting.size) w.unref();
    if (error) asked?.reject(Object.assign(new Error(error.message), { code: error.code }));
    else asked?.resolve();
  });
  w.on('error', (err: Error) => (why = err));
  w.on('exit', () => {
    worker = undefined;
    const left = [...waiting.values()];
    waiting.clear();
    for (const asked of left) asked.reject(why);
  });
  return w;
}

export const restsBetweenFiles = async (dir: string, devDrive: (dir: string) => Promise<boolean> = onDevDrive, platform: NodeJS.Platform = process.platform): Promise<boolean> =>
  platform === 'win32' && belugaEnv('DELETE_PRIORITY') !== 'normal' && !(await devDrive(dir));

/**
 * Delete a folder that can be big (a node_modules), one after another, on a thread of its own. Node's
 * `rm` asks for every file of a folder at once: tens of thousands of calls queue for its 4 file threads,
 * and every other read and write of the engine waits behind them for seconds. On Windows it also rests
 * between files: NTFS holds up every write on the disk for seconds while files go at full speed. Not on a
 * Dev Drive (ReFS).
 *
 * As `rm` with `force`: a missing folder is fine. What can go goes; it throws for the first thing that couldn't.
 */
export async function removeTree(dir: string): Promise<void> {
  const paced = await restsBetweenFiles(dir);
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject });
    worker ??= start();
    // A process that is done otherwise still waits for a delete under way, as it does for `rm`.
    worker.ref();
    worker.postMessage({ id, dir, paced } satisfies RemoveAsk);
  });
}
