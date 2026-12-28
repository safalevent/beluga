import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker, type WorkerOptions } from 'node:worker_threads';

/**
 * Start the worker thread in `name` (without its extension), next to the module at `from`: the compiled
 * .js in a built Beluga, the .ts itself from source (tests, tsx). A worker file run from source by Node
 * alone may import only `node:` modules and types.
 */
export function startWorkerFile(from: string, name: string, options: WorkerOptions = {}): Worker {
  const built = new URL(`./${name}.js`, from);
  if (existsSync(fileURLToPath(built))) return new Worker(built, { ...options, execArgv: [] });
  // Node older than 22.18 can't read types by itself.
  return new Worker(new URL(`./${name}.ts`, from), { ...options, execArgv: process.features.typescript ? [] : ['--import', 'tsx'] });
}
