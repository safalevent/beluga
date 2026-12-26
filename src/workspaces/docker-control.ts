import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { redactSecrets } from '../shared/steps.js';
import { LOOK_MS, REMOVE_MS, docker, dockerBin } from './docker.js';

/** What a person does with one container from the Docker tab (BLG-1840), and what it reads while it shows. */

export type DockerAct = 'start' | 'stop' | 'restart';

export const actOn = async (id: string, act: DockerAct): Promise<boolean> => (await docker([act, id], REMOVE_MS)).ok;

export interface DockerUse {
  /** "0.42%" and "118.9MiB", as Docker says them. */
  readonly cpu: string;
  readonly memory: string;
}

/** CPU and memory now, by short id. It takes Docker a second or two to measure. */
export async function usage(ids: readonly string[]): Promise<Record<string, DockerUse>> {
  if (!ids.length) return {};
  const r = await docker(['stats', '--no-stream', '--no-trunc', '--format', '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}', ...ids], LOOK_MS);
  const rows = r.out.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 3);
  return Object.fromEntries(rows.map(([id, cpu, mem]) => [id!.slice(0, 12), { cpu: cpu!, memory: mem!.split(' / ')[0]! }]));
}

const LINES = 400;
const MAX_CHARS = 256 * 1024;

/**
 * The end of a container's log, secrets hidden. It writes on two streams: each line's time puts them
 * back in order.
 */
export function logTail(id: string): Promise<string> {
  const bin = dockerBin();
  if (!bin) return Promise.resolve('');
  return new Promise((resolve) => {
    const child = spawn(bin, ['logs', '--timestamps', '--tail', String(LINES), id], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const texts = ['', ''];
    [child.stdout, child.stderr].forEach((s, i) => s.setEncoding('utf8').on('data', (d: string) => (texts[i] = (texts[i]! + d).slice(-MAX_CHARS))));
    const timer = setTimeout(() => child.kill('SIGKILL'), LOOK_MS);
    const done = (): void => {
      clearTimeout(timer);
      const lines = texts.flatMap((t) => t.split('\n').filter((l) => /^\d{4}-\d\d-\d\dT/.test(l)));
      const ordered = lines.map((l) => ({ at: l.slice(0, l.indexOf(' ')), text: l.slice(l.indexOf(' ') + 1) })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      resolve(redactSecrets(stripVTControlCharacters(ordered.slice(-LINES).map((l) => l.text.replace(/\r$/, '')).join('\n'))));
    };
    child.on('close', done);
    child.on('error', done);
  });
}

/** A shell in a container: bash when it has it, else sh. */
export const shellIn = (id: string): { file: string; args: string[] } | undefined => {
  const file = dockerBin();
  return file ? { file, args: ['exec', '-it', id, 'sh', '-c', 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'] } : undefined;
};
