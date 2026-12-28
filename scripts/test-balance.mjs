// Splits the suite into CI's parts by time, not by number of files: a run is as slow as its slowest part.
// scripts/test-times.json has the seconds of the slow files, from a CI run on Linux. It needs no care:
// a file that isn't in it counts as a quick one, and old numbers only make the parts less even.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BaseSequencer } from 'vitest/node';

const TIMES = JSON.parse(readFileSync(new URL('./test-times.json', import.meta.url), 'utf8'));
/** Seconds to load the app's code: a file that runs alone pays it, one that shares it hardly does. */
const LOAD_ALONE = 1;
const LOAD_SHARED = 0.1;

/** `files` ({ file, shared }) in `count` parts of about the same time, the same on every machine. */
export function balance(files, count, times = TIMES) {
  const cost = ({ file, shared }) => (times[file] ?? 0) + (shared ? LOAD_SHARED : LOAD_ALONE);
  const parts = Array.from({ length: count }, () => ({ time: 0, files: [] }));
  const order = [...files].sort((a, b) => cost(b) - cost(a) || (a.file < b.file ? -1 : 1));
  for (const f of order) {
    const least = parts.reduce((a, b) => (b.time < a.time ? b : a));
    least.time += cost(f);
    least.files.push(f);
  }
  return parts.map((p) => p.files);
}

export class BalancedSequencer extends BaseSequencer {
  async shard(specs) {
    const { root, shard } = this.ctx.config;
    const files = specs.map((spec) => ({ spec, file: path.relative(root, spec.moduleId).split(path.sep).join('/'), shared: spec.project.config.isolate === false }));
    return balance(files, shard.count)[shard.index - 1].map((f) => f.spec);
  }
}
