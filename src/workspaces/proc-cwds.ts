import { runBounded } from './bounded-run.js';

/** Each process's folder (lsof), for the pids asked. */
export async function cwdsOf(pids: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length || process.platform === 'win32') return out;
  const text = (await runBounded('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], 5_000, 16 * 1024 * 1024)).out;
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1));
  }
  return out;
}
