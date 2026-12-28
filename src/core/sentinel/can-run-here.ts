import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Sentinel } from './model.js';
import { defOf, whaleNeeds } from './whale-def.js';

/**
 * Whether this computer has what a whale needs, for one that came from another computer of yours
 * (docs/sentinel-bots.md, On all your computers). One that lacks something here waits for a computer
 * that has it, and shows what that one did: it never fails here for a file that is somewhere else.
 * One that was made here is never looked at: a missing file is then its own news.
 */

const HOME = /(?:\$HOME|\$\{HOME\}|~)[\\/]([^\s"'`;|&<>()$*?{}:,\\]+)/g;
const ABSOLUTE = /(?:^|[\s"'`=(:])((?:\/Users\/|\/home\/)[^\s"'`;|&<>()$*?{}:,\\]+)/g;
const AGAIN_MS = 60_000;

/** The files and folders its steps name outside any project. */
export function pathsIn(s: Pick<Sentinel, 'steps'>, home = homedir()): string[] {
  const text = s.steps.map((st) => (st.kind === 'script' ? `${st.command}\n${st.code ?? ''}` : st.kind === 'claude' ? st.prompt : st.kind === 'measure' && st.source ? Object.values(st.source).filter((v): v is string => typeof v === 'string').join('\n') : '')).join('\n');
  const tidy = (p: string): string => p.replace(/[.\]/]+$/, '');
  return [...new Set([...[...text.matchAll(HOME)].map((m) => path.join(home, tidy(m[1]!))), ...[...text.matchAll(ABSOLUTE)].map((m) => tidy(m[1]!))])];
}

const program = (name: string): boolean => {
  const ends = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  return (process.env.PATH ?? '').split(path.delimiter).some((dir) => dir && ends.some((e) => existsSync(path.join(dir, name + e))));
};

export interface LacksDeps {
  /** The variables it sees here. */
  readonly env: (s: Sentinel) => Readonly<Record<string, string>>;
  readonly exists?: (file: string) => boolean;
  readonly program?: (name: string) => boolean;
  readonly home?: string;
}

/** What it lacks here, in words: "the file mail.py". None: it can run here. */
export function lacksOf(s: Sentinel, deps: LacksDeps): string | undefined {
  const exists = deps.exists ?? existsSync;
  let needs;
  try {
    needs = whaleNeeds(defOf(s));
  } catch {
    return undefined;
  }
  const file = pathsIn(s, deps.home).find((p) => !exists(p));
  if (file) return `the file ${path.basename(file)}`;
  const missing = needs.programs.find((p) => !(deps.program ?? program)(p));
  if (missing) return `the program ${missing}`;
  if (!needs.variables.length) return undefined;
  const env = deps.env(s);
  const name = needs.variables.find((v) => env[v] === undefined);
  return name && `the variable ${name}`;
}

/** The same, looked at once a minute at most for each whale, and again when it changed. */
export class LacksHere {
  private readonly known = new Map<string, { readonly of: number; readonly at: number; readonly lacks: string | undefined }>();

  constructor(
    private readonly deps: LacksDeps & { /** It came from another computer of yours, and never ran here. */ readonly came: (s: Sentinel) => boolean; readonly now?: () => number },
  ) {}

  of(s: Sentinel): string | undefined {
    if (!this.deps.came(s)) return undefined;
    const now = (this.deps.now ?? Date.now)();
    const had = this.known.get(s.id);
    if (had && had.of === s.updatedAt && now - had.at < AGAIN_MS) return had.lacks;
    const lacks = lacksOf(s, this.deps);
    this.known.set(s.id, { of: s.updatedAt, at: now, lacks });
    return lacks;
  }
}
