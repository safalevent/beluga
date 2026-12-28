import { execFileSync } from 'node:child_process';
import { execFile } from './proc.js';
import { readFileSync, statSync } from 'node:fs';
import { isBelugaDaemon } from './stale-daemons.js';

/**
 * Whether the process a pid file names is still the one that wrote it (BLG-1771). A Beluga that ends
 * without cleaning up (a crash, the power, a forced restart) leaves its number behind, and the system
 * gives numbers out again: after a restart, 591 can be a widget. "Is 591 running?" then says yes for
 * good. A process that started after the file was written can't have written it, whatever it is.
 */

export interface ProcessFacts {
  /** When it started (ms). */
  readonly startedAt?: number;
  readonly command?: string;
}

/** Start times are read in whole seconds. */
const SLACK_MS = 2_000;

/** The rule, on facts: when it started decides; else what it is; else (nothing known) it counts, as a running process always did. */
export function wrote(writtenAt: number, facts: ProcessFacts): boolean {
  if (facts.startedAt !== undefined) return facts.startedAt <= writtenAt + SLACK_MS;
  return facts.command === undefined || isBelugaDaemon(facts.command);
}

/** `[[dd-]hh:]mm:ss`, as `ps -o etime=` says how long a process has run, in ms. */
export function elapsedMs(etime: string): number | undefined {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!m) return undefined;
  const [days = 0, hours = 0, minutes = 0, seconds = 0] = m.slice(1).map((n) => Number(n ?? 0));
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

/** Linux without `ps` (a slim container): /proc says the same. Its clock ticks are 100 a second. */
function linuxFacts(pid: number): ProcessFacts {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  // The name in brackets can hold spaces and brackets: the numbers start after the last one.
  const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
  const up = Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
  const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
  return { ...(Number.isFinite(ticks) && Number.isFinite(up) ? { startedAt: Date.now() - (up - ticks / 100) * 1000 } : {}), ...(command ? { command } : {}) };
}

const windowsAsk = (pid: number): [string, string[]] => {
  const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; @{ command = $p.CommandLine; ran = ((Get-Date) - $p.CreationDate).TotalMilliseconds } | ConvertTo-Json -Compress`;
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]];
};

function windowsSaid(text: string): ProcessFacts {
  const said = JSON.parse(text) as { command?: unknown; ran?: unknown };
  return { ...(typeof said.ran === 'number' ? { startedAt: Date.now() - said.ran } : {}), ...(typeof said.command === 'string' ? { command: said.command } : {}) };
}

/** What the system says about a running process; nothing when it can't be asked. */
export function processFacts(pid: number): ProcessFacts {
  try {
    if (process.platform === 'linux') return linuxFacts(pid);
    if (process.platform === 'win32') return windowsSaid(execFileSync(...windowsAsk(pid), { encoding: 'utf8', timeout: 10_000, windowsHide: true }));
    const said = execFileSync('/bin/ps', ['-o', 'etime=,command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2_000 }).trim();
    const [etime = '', ...command] = said.split(/\s+/);
    const ran = elapsedMs(etime);
    return { ...(ran === undefined ? {} : { startedAt: Date.now() - ran }), ...(command.length ? { command: command.join(' ') } : {}) };
  } catch {
    return {};
  }
}

/** Asked once per process and file: `beluga stop` looks ten times a second, and Windows takes a second to answer. */
const known = new Map<string, boolean>();

/** Whether running process `pid` is the one that wrote `file` (its own process always is). */
export function stillWriter(pid: number, file: string): boolean {
  if (pid === process.pid) return true;
  let writtenAt: number;
  try {
    writtenAt = statSync(file).mtimeMs;
  } catch {
    return false;
  }
  const key = `${pid}:${writtenAt}:${file}`;
  const was = known.get(key);
  if (was !== undefined) return was;
  const is = wrote(writtenAt, processFacts(pid));
  known.set(key, is);
  return is;
}

/** Ask ahead for stillWriter, off the engine's thread: on Windows the answer takes a second, and starting the network must not wait on it. */
export async function askWriter(pid: number, file: string): Promise<void> {
  if (process.platform !== 'win32' || pid === process.pid) return;
  try {
    const writtenAt = statSync(file).mtimeMs;
    const key = `${pid}:${writtenAt}:${file}`;
    if (known.has(key)) return;
    const facts = await new Promise<ProcessFacts>((resolve) => {
      execFile(...windowsAsk(pid), { encoding: 'utf8', timeout: 10_000, windowsHide: true }, (err, out) => {
        try {
          resolve(err ? {} : windowsSaid(out));
        } catch {
          resolve({});
        }
      });
    });
    known.set(key, wrote(writtenAt, facts));
  } catch {
    // No such file: nobody holds it.
  }
}
