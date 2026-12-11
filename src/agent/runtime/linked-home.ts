import { copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A folder for an agent's CLI that is yours but for a few files: everything in `from` is linked into
 * `into`, so what you add shows up and what a run writes there is yours. Used where only the sign-in
 * may differ: a bring-your-own endpoint (endpoint-home.ts) and another subscription (subscription-home.ts).
 * Nothing in `from` is ever changed.
 */

type Settings = Record<string, unknown>;

interface LinkRules {
  /** What the CLI keeps there on its own: never linked to yours (a link to yours is taken out). */
  readonly own: (name: string) => boolean;
  /** A settings file that can't come along as it is: what goes there instead, as a copy. Undefined: linked like the rest. */
  readonly copied?: (name: string, read: () => Settings) => Settings | undefined;
  /** Puts aside what was made there and yours has too now; false when it can't, and it stays. Without: a file there is yours again, a folder stays. */
  readonly aside?: (here: string, name: string) => boolean;
}

/** Where a file can't be linked (Windows, without the right to), it's copied with this time: one that has another was changed there. */
const COPIED = new Date(1_000_000_000_000);

/** Link what's in `from` into `into` (which exists); the names that couldn't come along. A link to something gone goes. */
export function linkHome(from: string, into: string, rules: LinkRules): string[] {
  const yours = existsSync(from) ? readdirSync(from).filter((name) => !rules.own(name)) : [];
  clearStale(from, into, new Set(yours), rules);
  return yours.filter((name) => !bringIn(path.join(from, name), path.join(into, name), rules));
}

/** Settings written whole or not at all, as a run may be reading them, and never through a link to yours. */
export function writeSettings(settings: Settings, here: string): void {
  replace(here, (tmp) => writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 }));
}

/** Links that point somewhere else, or at something gone, go. One that never led to yours was made there (where those are put aside). */
function clearStale(from: string, into: string, wanted: ReadonlySet<string>, rules: LinkRules): void {
  for (const name of readdirSync(into)) {
    const here = path.join(into, name);
    try {
      if (!isLink(here)) continue;
      const to = leadsTo(here);
      if ((wanted.has(name) && to === path.join(from, name)) || (rules.aside && path.dirname(to) !== from)) continue;
      rmSync(here, { force: true });
    } catch {
      // Left as it is: the next run tries again.
    }
  }
}

/** One thing of yours into the folder; false when it couldn't come along. */
function bringIn(there: string, here: string, rules: LinkRules): boolean {
  try {
    const copy = rules.copied?.(path.basename(there), () => readSettings(there));
    if (copy) {
      if (isLink(here) || textOf(here) !== `${JSON.stringify(copy, null, 2)}\n`) writeSettings(copy, here);
      return true;
    }
    const folder = statSync(there).isDirectory();
    if (isLink(here) && leadsTo(here) === there) return true;
    const mine = lstatSync(here, { throwIfNoEntry: false });
    if (mine?.isFile() && mine.mtimeMs === COPIED.getTime() && same(here, there)) return true;
    if (mine && !rules.aside && mine.isDirectory()) return true;
    if (mine && rules.aside && !spare(here, there) && !rules.aside(here, path.basename(here))) return false;
    try {
      // A junction for a folder needs no rights on Windows; a file there may need copying instead.
      replace(here, (tmp) => symlinkSync(there, tmp, folder ? 'junction' : 'file'));
    } catch (err) {
      if (folder) throw err;
      replace(here, (tmp) => {
        copyFileSync(there, tmp);
        utimesSync(tmp, COPIED, COPIED);
      });
    }
    return true;
  } catch {
    return false;
  }
}

/** Nothing is lost without it: an empty folder (taken out), a file that says what yours says, a copy of yours nobody changed. */
function spare(here: string, there: string): boolean {
  const mine = lstatSync(here);
  if (mine.isDirectory() && !readdirSync(here).length) {
    rmdirSync(here);
    return true;
  }
  return mine.isFile() && (mine.mtimeMs === COPIED.getTime() || same(here, there));
}

/** Something new in a place, in one step: whoever looks there finds the old or the new. */
function replace(here: string, make: (tmp: string) => void): void {
  const tmp = `${here}.${process.pid}.tmp`;
  try {
    rmSync(tmp, { force: true });
    make(tmp);
    renameSync(tmp, here);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readSettings(file: string): Settings {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not settings');
  return parsed as Settings;
}

const leadsTo = (link: string): string => path.resolve(path.dirname(link), readlinkSync(link));
const isLink = (p: string): boolean => Boolean(lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink());
const textOf = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

function same(a: string, b: string): boolean {
  const [one, two] = [statSync(a), statSync(b)];
  return one.isFile() && two.isFile() && one.size === two.size && readFileSync(a).equals(readFileSync(b));
}
