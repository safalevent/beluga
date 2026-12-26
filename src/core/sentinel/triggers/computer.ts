import path from 'node:path';
import { BATTERY_LOW, type ComputerTrigger, DISK_LOW_GB } from '../model.js';
import { MINUTE, type TriggerContext, type TriggerDeps, type TriggerEvent, startPolling } from './types.js';
import { THIS_COMPUTER } from '../../../shared/assistant.js';

/**
 * This computer (docs/sentinel-bots.md): it wakes, a file lands in a folder, an app opens or quits,
 * the battery or the disk runs low, the charger goes in or out. Only what a sentinel that is on
 * listens for is looked at, and it fires on the change: what was so before it was turned on is not
 * news (but a disk that is low already is said at once).
 */

export interface FolderEntry {
  readonly name: string;
  readonly size: number;
  /** When it came to be there (its last change of place or name). */
  readonly at: number;
}
export interface Power {
  readonly percent: number;
  readonly plugged: boolean;
}
/** What is asked of the computer (computer-probe.ts; the tests' and the demo's own). */
export interface ComputerProbe {
  readonly home: string;
  /** The names of the apps that run. */
  apps(): Promise<readonly string[]>;
  /** None: no battery. */
  power(): Promise<Power | undefined>;
  freeBytes(dir: string): Promise<number>;
  /** The files in a folder; none: there is no such folder. */
  folder(dir: string): Promise<readonly FolderEntry[] | undefined>;
}

const GB = 1024 ** 3;
const FOLDER_MS = 10_000;
const APPS_MS = 5_000;
const WAKE_MS = 15_000;
/** Asleep at least this long counts as waking up (a busy computer can hold a timer for a while). */
const SLEPT_MS = 90_000;
/** More files than this at once are told as one event (an archive unpacked, a folder synced). */
const EACH = 5;

/** "~/Downloads" as a real path. */
export const folderPath = (folder: string, home: string): string => path.resolve(folder.trim().replace(/^~(?=$|[\\/])/, home));

/** Files still on their way: a browser's part file, an editor's, a hidden one. */
const PARTIAL = /^[.~]|\.(crdownload|download|part|partial|tmp|opdownload)$/i;

/** `*.pdf`, `invoice*`, `*.png, *.jpg`: * for any run of characters, ? for one; none matches every name. */
export function nameMatches(name: string, pattern: string | undefined): boolean {
  const patterns = (pattern ?? '').split(',').flatMap((p) => p.trim() || []);
  if (!patterns.length) return true;
  return patterns.some((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(name));
}

export interface FolderCursor {
  /** Files that came after this are new, also those that came while Beluga was closed. */
  readonly at: number;
}
export interface FolderSeen {
  /** Files told, or there before: by name, when they came. */
  readonly known: ReadonlyMap<string, number>;
  /** New ones whose size is still watched: told once it holds still for one look. */
  readonly growing: ReadonlyMap<string, number>;
}

/** One look at a folder against the last: what to remember, and the files that have landed. */
export function folderStep(t: Pick<ComputerTrigger, 'match'>, seen: FolderSeen | undefined, cursor: FolderCursor | undefined, entries: readonly FolderEntry[]): { readonly seen: FolderSeen; readonly landed: readonly FolderEntry[] } {
  const files = entries.filter((e) => !PARTIAL.test(e.name) && nameMatches(e.name, t.match));
  // The first look: what is there was there before, but for what came while Beluga was closed.
  const known = seen?.known ?? new Map(files.filter((e) => !cursor || e.at <= cursor.at).map((e) => [e.name, e.at]));
  // One it knows that was only written to again did not land.
  const fresh = files.filter((e) => !known.has(e.name));
  const landed = fresh.filter((e) => seen?.growing.get(e.name) === e.size);
  const told = new Set(landed.map((e) => e.name));
  const there = new Set(files.map((e) => e.name));
  return {
    // One that was deleted and comes back is new again.
    seen: { known: new Map([...[...known].filter(([n]) => there.has(n)), ...landed.map((e) => [e.name, e.at] as const)]), growing: new Map(fresh.filter((e) => !told.has(e.name)).map((e) => [e.name, e.size])) },
    landed,
  };
}

/** Low once when it falls to `at`, and again only after it was well above it (5 more) or on the charger. */
export function batteryStep(at: number, was: { readonly told: boolean } | undefined, now: Power): { readonly state: { readonly told: boolean }; readonly fire: boolean } {
  const low = !now.plugged && now.percent <= at;
  if (!was) return { state: { told: low }, fire: false };
  if (low && !was.told) return { state: { told: true }, fire: true };
  return { state: { told: was.told && !now.plugged && now.percent < at + 5 }, fire: false };
}

/** The same for the disk: again only once a fifth more is free. */
export function diskStep(gb: number, was: { readonly told: boolean } | undefined, free: number): { readonly state: { readonly told: boolean }; readonly fire: boolean } {
  const low = free < gb * GB;
  if (!was) return { state: { told: false }, fire: low };
  return { state: { told: low || (was.told && free < gb * GB * 1.2) }, fire: low && !was.told };
}

const landedEvent = (dir: string, files: readonly FolderEntry[]): TriggerEvent =>
  files.length === 1
    ? { summary: `${files[0]!.name} landed in ${path.basename(dir)}`, payload: { folder: dir, file: files[0]!.name, path: path.join(dir, files[0]!.name), size: files[0]!.size } }
    : { summary: `${files.length} files landed in ${path.basename(dir)}`, payload: { folder: dir, files: files.slice(0, 200).map((f) => ({ file: f.name, path: path.join(dir, f.name), size: f.size })) } };

export function startComputer(t: ComputerTrigger, ctx: TriggerContext<FolderCursor & { readonly told?: boolean }>, deps: TriggerDeps): () => void {
  const probe = deps.computer;
  const now = deps.now ?? Date.now;
  if (!probe) {
    ctx.trouble('Listening to a computer needs the Beluga app');
    return () => undefined;
  }
  switch (t.what) {
    case 'wakes': {
      let last = now();
      const timer = setInterval(() => {
        const at = now();
        if (at - last > SLEPT_MS) ctx.fire({ summary: `${THIS_COMPUTER} woke up`, payload: { asleepSince: new Date(last).toISOString() } });
        last = at;
      }, WAKE_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    }
    case 'file-added': {
      if (!t.folder?.trim()) {
        ctx.trouble('Pick the folder it watches');
        return () => undefined;
      }
      const dir = folderPath(t.folder, probe.home);
      const refused = deps.folderRefusal?.(dir);
      if (refused) {
        ctx.trouble(refused);
        return () => undefined;
      }
      let seen: FolderSeen | undefined;
      return startPolling(
        ctx,
        async () => {
          const entries = await probe.folder(dir);
          if (!entries) return `There is no folder ${dir}`;
          const step = folderStep(t, seen, ctx.cursor(), entries);
          seen = step.seen;
          // Kept as of the newest file told or known, never one that still grows.
          const at = Math.max(ctx.cursor()?.at ?? 0, ...step.seen.known.values());
          if (at !== ctx.cursor()?.at) ctx.save({ at });
          if (step.landed.length > EACH) ctx.fire(landedEvent(dir, step.landed));
          else for (const f of step.landed) ctx.fire(landedEvent(dir, [f]));
          return undefined;
        },
        { everyMs: FOLDER_MS, failing: `${path.basename(dir)} couldn’t be read` },
      );
    }
    case 'app-opened':
    case 'app-quit': {
      const want = t.app?.trim().replace(/\.(app|exe)$/i, '');
      if (!want) {
        ctx.trouble('Say which app it listens for');
        return () => undefined;
      }
      let was: boolean | undefined;
      return startPolling(
        ctx,
        async () => {
          const open = (await probe.apps()).some((a) => a.toLowerCase() === want.toLowerCase());
          const changed = was !== undefined && was !== open;
          was = open;
          if (changed && open === (t.what === 'app-opened')) ctx.fire({ summary: `${want} ${open ? 'opened' : 'quit'}`, payload: { app: want, what: open ? 'opened' : 'quit' } });
          return undefined;
        },
        { everyMs: APPS_MS },
      );
    }
    case 'battery-low':
    case 'plugged-in':
    case 'unplugged': {
      let low: { readonly told: boolean } | undefined;
      let plugged: boolean | undefined;
      return startPolling(
        ctx,
        async () => {
          const p = await probe.power();
          if (!p) return `${THIS_COMPUTER} has no battery`;
          if (t.what === 'battery-low') {
            const step = batteryStep(t.percent ?? BATTERY_LOW, low, p);
            low = step.state;
            if (step.fire) ctx.fire({ summary: `The battery is at ${p.percent}%`, payload: { percent: p.percent } });
            return undefined;
          }
          const changed = plugged !== undefined && plugged !== p.plugged;
          plugged = p.plugged;
          if (changed && p.plugged === (t.what === 'plugged-in')) ctx.fire({ summary: p.plugged ? 'The charger is plugged in' : 'The charger is unplugged', payload: { ...p } });
          return undefined;
        },
        { everyMs: t.what === 'battery-low' ? MINUTE : 10_000 },
      );
    }
    case 'disk-low':
      return startPolling(
        ctx,
        async () => {
          const free = await probe.freeBytes(probe.home);
          // Kept, so a restart with a full disk doesn't say it again.
          const step = diskStep(t.freeGb ?? DISK_LOW_GB, ctx.cursor()?.told === undefined ? undefined : { told: ctx.cursor()!.told! }, free);
          const told = step.fire || step.state.told;
          if (told !== ctx.cursor()?.told) ctx.save({ at: now(), told });
          if (step.fire) ctx.fire({ summary: `${(free / GB).toFixed(1)} GB free`, payload: { freeGb: Math.round((free / GB) * 10) / 10 } });
          return undefined;
        },
        { everyMs: 10 * MINUTE },
      );
  }
}
