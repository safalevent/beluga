import { execFile } from 'node:child_process';
import { promises as fs, statfs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ComputerProbe, FolderEntry, Power } from './computer.js';

/** What the computer trigger asks this computer, on macOS, Windows and Linux: its apps, its power, its disk, a folder. */

const run = promisify(execFile);
const out = async (cmd: string, args: readonly string[]): Promise<string> => (await run(cmd, [...args], { timeout: 8_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })).stdout;

/** The apps in `ps`' list: on a Mac the bundles' own names, elsewhere the programs'. */
export function appsIn(ps: string): string[] {
  const names = ps.split('\n').flatMap((line) => {
    const cmd = line.trim();
    if (!cmd) return [];
    // The app itself, not a helper inside it ("…/Figma.app/Contents/Frameworks/Figma Helper.app/…").
    const bundle = /^.*?\/([^/]+)\.app\/Contents\/MacOS\/[^/]+$/.exec(cmd);
    if (bundle) return cmd.indexOf('.app/') === cmd.lastIndexOf('.app/') ? [bundle[1]!] : [];
    return cmd.includes('.app/') ? [] : [path.posix.basename(cmd)];
  });
  return [...new Set(names)];
}

/** `pmset -g batt`: undefined on a Mac with no battery. */
export function powerIn(pmset: string): Power | undefined {
  const percent = /(\d{1,3})%/.exec(pmset)?.[1];
  return percent === undefined ? undefined : { percent: Number(percent), plugged: /'AC Power'/.test(pmset) };
}

async function linuxPower(): Promise<Power | undefined> {
  const root = '/sys/class/power_supply';
  const read = (name: string, file: string): Promise<string> => fs.readFile(path.join(root, name, file), 'utf8').then((t) => t.trim(), () => '');
  const names = await fs.readdir(root).catch(() => [] as string[]);
  let percent: number | undefined;
  let plugged = false;
  for (const name of names) {
    const type = await read(name, 'type');
    // A mouse or a keyboard has a battery too: only the computer's own.
    if (type === 'Battery' && (await read(name, 'scope')) !== 'Device') {
      const n = Number(await read(name, 'capacity'));
      if (Number.isFinite(n)) percent = Math.min(percent ?? 100, n);
      if (/^(Charging|Full|Not charging)$/.test(await read(name, 'status'))) plugged = true;
    } else if (type === 'Mains' && (await read(name, 'online')) === '1') plugged = true;
  }
  return percent === undefined ? undefined : { percent, plugged };
}

async function windowsPower(): Promise<Power | undefined> {
  const text = await out('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Battery | Select-Object EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress']);
  if (!text.trim()) return undefined;
  const raw = JSON.parse(text) as { EstimatedChargeRemaining?: number; BatteryStatus?: number } | Array<{ EstimatedChargeRemaining?: number; BatteryStatus?: number }>;
  const b = Array.isArray(raw) ? raw[0] : raw;
  // 1, 4 and 5: on the battery (discharging, low, critical).
  return typeof b?.EstimatedChargeRemaining === 'number' ? { percent: b.EstimatedChargeRemaining, plugged: ![1, 4, 5].includes(b.BatteryStatus ?? 1) } : undefined;
}

async function folder(dir: string): Promise<FolderEntry[] | undefined> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  const found = await Promise.all(
    names.map(async (name): Promise<FolderEntry[]> => {
      const st = await fs.stat(path.join(dir, name)).catch(() => undefined);
      return st?.isFile() ? [{ name, size: st.size, at: st.ctimeMs }] : [];
    }),
  );
  return found.flat();
}

export const computerProbe: ComputerProbe = {
  home: os.homedir(),
  apps: async () => (process.platform === 'win32' ? [...new Set((await out('tasklist', ['/fo', 'csv', '/nh'])).split('\n').flatMap((l) => /^"([^"]+?)(?:\.exe)?"/i.exec(l)?.[1] ?? []))] : appsIn(await out('ps', ['-axo', 'comm=']))),
  power: async () => (process.platform === 'darwin' ? powerIn(await out('pmset', ['-g', 'batt'])) : process.platform === 'win32' ? windowsPower() : linuxPower()),
  freeBytes: (dir) => new Promise((resolve, reject) => statfs(dir, (err, st) => (err ? reject(err) : resolve(st.bavail * st.bsize)))),
  folder,
};
