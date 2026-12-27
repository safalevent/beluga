// Environment variables you give Beluga for your shells, scripts and Claude, as data (no file
// access), so the core and the Mac app check them the same way. Browser-safe.

/** A variable name a shell accepts: letters, digits and _, not starting with a digit. */
export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_ENV_VARS = 200;
export const MAX_ENV_VALUE = 32_000;

export interface EnvVar {
  readonly key: string;
  readonly value: string;
}

/** What's wrong with a name, in plain words (undefined when it's fine). */
export function envKeyProblem(key: string): string | undefined {
  if (!key) return 'Give it a name';
  if (/^[0-9]/.test(key)) return "Names can't start with a digit";
  if (!ENV_KEY.test(key)) return 'Use letters, digits and _ only';
  return undefined;
}

/** Problems per row (by index): bad names and names used twice. Empty rows are skipped. */
export function envProblems(vars: readonly EnvVar[]): ReadonlyMap<number, string> {
  const problems = new Map<number, string>();
  const seen = new Set<string>();
  vars.forEach((v, i) => {
    if (!v.key && !v.value) return;
    const problem = envKeyProblem(v.key) ?? (seen.has(v.key) ? `${v.key} is already set above` : v.value.length > MAX_ENV_VALUE ? 'That value is too long' : undefined);
    if (problem) problems.set(i, problem);
    seen.add(v.key);
  });
  return problems;
}

const unescape = (body: string): string => body.replace(/\\([n"\\])/g, (_, c: string) => (c === 'n' ? '\n' : c));

/** The value on the right of a KEY=: quotes taken off, escapes read (in double quotes), a trailing " # comment" left out. */
export const unquoteEnv = (raw: string): string => {
  const v = raw.trim();
  // Up to the first closing quote that isn't escaped; only a comment may follow it.
  const double = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/.exec(v);
  if (double) return unescape(double[1] ?? '');
  const single = /^'([^']*)'(?:\s+#.*)?$/.exec(v);
  if (single) return single[1] ?? '';
  // Quotes inside that nobody escaped ("{"a":1}", 'it's'): the outer pair goes.
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return unescape(v.slice(1, -1));
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  // Unquoted: a trailing " # comment" isn't part of the value.
  return v.replace(/\s+#.*$/, '');
};

/**
 * KEY=value lines (a pasted block, or a .env file): `export` is allowed, quotes are removed,
 * blank lines and # comments are skipped. Lines that aren't KEY=value come back in `skipped`.
 */
export function parseEnvText(text: string): { vars: EnvVar[]; skipped: string[] } {
  const vars = new Map<string, string>();
  const skipped: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^(?:export\s+)?([^=\s]+)\s*=(.*)$/.exec(trimmed);
    if (!m?.[1] || envKeyProblem(m[1])) {
      skipped.push(trimmed);
      continue;
    }
    vars.set(m[1], unquoteEnv(m[2] ?? ''));
  }
  return { vars: [...vars].map(([key, value]) => ({ key, value })), skipped };
}

/** Rows into a name → value record (later rows win; empty names are dropped). */
export const envRecord = (vars: readonly EnvVar[]): Record<string, string> => Object.fromEntries(vars.filter((v) => v.key).map((v) => [v.key, v.value]));

/** Layers merged in order: each one overrides the ones before it. */
export const mergeEnv = (...layers: ReadonlyArray<Readonly<Record<string, string>> | undefined>): Record<string, string> => Object.assign({}, ...layers.filter(Boolean)) as Record<string, string>;

/** Rows replaced or added by an import (same name: the imported value wins), keeping their order. */
export function importEnv(current: readonly EnvVar[], incoming: readonly EnvVar[]): EnvVar[] {
  const byKey = new Map(incoming.map((v) => [v.key, v.value]));
  const kept = current.filter((v) => v.key || v.value).map((v) => (byKey.has(v.key) ? { key: v.key, value: byKey.get(v.key)! } : v));
  const known = new Set(kept.map((v) => v.key));
  return [...kept, ...incoming.filter((v) => !known.has(v.key))];
}

/** Variable names per place, for screens (values stay in the core; ask it with env.get). */
export interface EnvKeys {
  readonly global: readonly string[];
  /** By project folder. */
  readonly projects: Readonly<Record<string, { readonly keys: readonly string[]; readonly dotenv: boolean }>>;
  /** By worktree id: the names it sets over its project's (BLG-924). */
  readonly worktrees?: Readonly<Record<string, readonly string[]>>;
}

export const NO_ENV_KEYS: EnvKeys = { global: [], projects: {}, worktrees: {} };

/** The names of the variables a sentinel can use (docs/sentinel-bots.md): its own win over the pod's, those over its project's, and those over yours. Never a value. */
export interface SentinelEnvNames {
  readonly own: readonly string[];
  /** The pod's, which every whale of yours gets (none: it has none, or this one doesn't get them). */
  readonly pod?: readonly string[];
  readonly project?: { readonly name: string; readonly keys: readonly string[] };
  /** More projects it may use the variables of (`here`: this computer has it). */
  readonly uses?: ReadonlyArray<{ readonly name: string; readonly origin?: string; readonly here: boolean; readonly keys: readonly string[] }>;
  readonly yours: readonly string[];
  /** It lives somewhere else (a factory's name): it uses the variables there, and holds none of its own here. */
  readonly livesOn?: string;
}
