/**
 * A teamed project's env between teammates' Macs (core/team/env-share.ts, BLG-1071): what screens
 * see, and the rules both sides keep. Names only here, never a value. Browser-safe: the Mac app and
 * the phone run it.
 */

/** Variables Beluga keeps for the project (Settings › Environment), asked for like a file. */
export const TEAM_ENV_KEPT = '@beluga';

/** At most this many files, and keys in one, said or asked for at once. */
export const MAX_TEAM_ENV_FILES = 32;
export const MAX_TEAM_ENV_KEYS = 200;
/** What one hand-over may weigh, every value together. */
export const MAX_TEAM_ENV_BYTES = 256 * 1024;

/**
 * Keys that make a program run something else (a preload, a startup file, a shell's rc, git's ssh
 * command): never sent, never written, whoever asks. A teammate's value for one would run their
 * choice of code on your Mac the next time anything starts there.
 */
const RUNS_CODE = /^(NODE_OPTIONS|NODE_PATH|LD_PRELOAD|LD_LIBRARY_PATH|LD_AUDIT|DYLD_\w*|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PERL5OPT|PERL5LIB|PERLLIB|RUBYOPT|RUBYLIB|BASH_ENV|ENV|ZDOTDIR|PROMPT_COMMAND|PATH|SHELL|HOME|GIT_\w*|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|ELECTRON_RUN_AS_NODE|EDITOR|VISUAL|PAGER|BROWSER|SSH_ASKPASS|SUDO_ASKPASS)$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A key that may go to (and be written for) a teammate. */
export const teamKeyOk = (key: string): boolean => key.length <= 128 && KEY.test(key) && !RUNS_CODE.test(key.toUpperCase());

/** A value that may: one line, no NUL, not too long. */
export const teamValueOk = (value: string): boolean => value.length <= 32_000 && !/[\r\n\0]/.test(value);

/** What's wanted from one file (or TEAM_ENV_KEPT): the keys missing here. */
export interface TeamEnvWant {
  readonly path: string;
  readonly keys: readonly string[];
}

/** A teammate asking for env they lack on their Mac: names only. */
export interface TeamEnvAsk {
  readonly id: string;
  readonly peerId: string;
  readonly name: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly wants: readonly TeamEnvWant[];
  readonly at: number;
}

/** Send Once, Always for This Team (asks for this project send without asking), or Don't Send. */
export type TeamEnvChoice = 'once' | 'always' | 'never';

/**
 * A teammate has keys this Mac lacks (BLG-1363): nothing is asked until you say Ask, with the
 * keys you pick. Names only.
 */
export interface TeamEnvOffer {
  readonly id: string;
  readonly peerId: string;
  readonly name: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly wants: readonly TeamEnvWant[];
  readonly at: number;
}

/** "ata has 3 keys your api env lacks". */
export function teamOfferWords(offer: Pick<TeamEnvOffer, 'name' | 'projectName' | 'wants'>): string {
  const n = wantedKeys(offer.wants);
  return `${offer.name} has ${n === 1 ? '1 key' : `${n} keys`} your ${offer.projectName} env lacks`;
}

/** Only the picked keys of some wants (none picked: none left). */
export function pickWants(wants: readonly TeamEnvWant[], picked: readonly TeamEnvKeyRef[]): TeamEnvWant[] {
  const on = new Set(picked.map((r) => `${r.path}\0${r.key}`));
  return wants.map((w) => ({ path: w.path, keys: w.keys.filter((k) => on.has(`${w.path}\0${k}`)) })).filter((w) => w.keys.length);
}

/** The keys of some wants that aren't in others. */
export function wantsLeft(wants: readonly TeamEnvWant[], taken: readonly TeamEnvWant[]): TeamEnvWant[] {
  const gone = new Set(taken.flatMap((w) => w.keys.map((k) => `${w.path}\0${k}`)));
  return wants.map((w) => ({ path: w.path, keys: w.keys.filter((k) => !gone.has(`${w.path}\0${k}`)) })).filter((w) => w.keys.length);
}

/** What this Mac asked a teammate for and waits on (the receiving side's line). */
export interface TeamEnvAsked {
  readonly peerId: string;
  readonly name: string;
  readonly keys: number;
  readonly at: number;
}

/** "STRIPE_KEY, DATABASE_URL and 3 more". */
export function keyList(keys: readonly string[], shown = 3): string {
  if (keys.length <= shown) return keys.length === 2 ? `${keys[0]} and ${keys[1]}` : keys.join(', ');
  return `${keys.slice(0, shown).join(', ')} and ${keys.length - shown} more`;
}

/** Where a want comes from, in words. */
export const wantPlace = (w: Pick<TeamEnvWant, 'path'>): string => (w.path === TEAM_ENV_KEPT ? 'the variables Beluga keeps' : w.path);

export const wantedKeys = (wants: readonly TeamEnvWant[]): number => wants.reduce((n, w) => n + w.keys.length, 0);

/** "Ata asks for 3 keys their .env lacks for acme/api". */
export function teamEnvWords(ask: Pick<TeamEnvAsk, 'name' | 'projectName' | 'wants'>): string {
  const n = wantedKeys(ask.wants);
  const where = ask.wants.length === 1 ? wantPlace(ask.wants[0]!) : `${ask.wants.length} env files`;
  return `${ask.name} asks for ${n === 1 ? '1 key' : `${n} keys`} from ${where} for ${ask.projectName}`;
}

/** The names, file by file: ".env: STRIPE_KEY, DATABASE_URL · apps/web/.env.local: NEXT_PUBLIC_URL". */
export const teamEnvDetail = (wants: readonly TeamEnvWant[]): string => wants.map((w) => `${wantPlace(w)}: ${keyList(w.keys, 6)}`).join(' · ');

/** What the team has that this Mac lacks: for each of their files, the keys not here (none: nothing missing). */
export function missingFrom(theirs: readonly TeamEnvWant[], mine: ReadonlyMap<string, ReadonlySet<string>>): TeamEnvWant[] {
  const out: TeamEnvWant[] = [];
  for (const f of theirs.slice(0, MAX_TEAM_ENV_FILES)) {
    const have = mine.get(f.path);
    const keys = [...new Set(f.keys)].filter((k) => teamKeyOk(k) && !have?.has(k)).slice(0, MAX_TEAM_ENV_KEYS).sort();
    if (keys.length) out.push({ path: f.path, keys });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** One string for a set of wants, to tell one from another (asked already, said no to). */
export const wantsPrint = (wants: readonly TeamEnvWant[]): string => wants.map((w) => `${w.path}:${w.keys.join(',')}`).join('|');

// ---- versions and the team's view of each key (BLG-1071, "in step")

/**
 * Which team version of a key's value: `l` a counter that only goes up (a Share takes the highest
 * any Mac has seen, plus one), `a` who shared it (peer id; '' for a value nobody shared), `at`
 * when. The later of two is the higher `l`, then the higher `a`: every Mac agrees which is newer,
 * so an older value arriving late is never taken over a newer one.
 */
export interface TeamEnvVersion {
  readonly l: number;
  readonly a: string;
  readonly at: number;
}

export const UNSHARED: TeamEnvVersion = { l: 0, a: '', at: 0 };

/** `x` is newer than `y`. */
export const newerVersion = (x: Pick<TeamEnvVersion, 'l' | 'a'>, y: Pick<TeamEnvVersion, 'l' | 'a'>): boolean => x.l > y.l || (x.l === y.l && x.a > y.a);

/**
 * How a key here stands with the team: the same everywhere it's set, a newer value shared by a
 * teammate, different (a change here or there nobody shared), only on this Mac, or only on theirs.
 */
export type TeamEnvKeyState = 'same' | 'newer' | 'differs' | 'only-you' | 'theirs';

/** How one teammate's value compares with yours. */
export type TeamEnvRelation = 'same' | 'newer' | 'older' | 'differs' | 'missing' | 'theirs';

export interface TeamEnvKeyStatus {
  readonly path: string;
  readonly key: string;
  readonly state: TeamEnvKeyState;
  /** Your value is a change made here since the version you had (never shared). */
  readonly changedHere?: true;
  /** Who shared the version you have, and when (none: nobody shared it). */
  readonly sharedBy?: string;
  readonly sharedAt?: number;
  /** Each teammate who said what they have (as of `seen`). */
  readonly peers: ReadonlyArray<{ readonly peerId: string; readonly name: string; readonly rel: TeamEnvRelation; readonly seen: number }>;
  /** The teammate with the newest value, for Use Theirs (state `newer`, `differs` or `theirs`). */
  readonly from?: { readonly peerId: string; readonly name: string; readonly at?: number };
}

/** One key of a share. */
export interface TeamEnvSharedKey {
  readonly path: string;
  readonly key: string;
  /** You have this key now: using the share replaces your value. */
  readonly replaces?: true;
  /** …and yours is a change made here nobody shared. */
  readonly yoursChanged?: true;
}

/** A teammate shared values with the team that are newer than yours: Use Them, or Not Now. */
export interface TeamEnvShare {
  readonly id: string;
  readonly peerId: string;
  readonly name: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly keys: readonly TeamEnvSharedKey[];
  readonly at: number;
  /** You said Use Them: it comes as soon as a teammate who has it is online. */
  readonly accepted?: true;
}

/** A key a screen acts on. */
export interface TeamEnvKeyRef {
  readonly path: string;
  readonly key: string;
}

/** "bob shared 2 new values for api". */
export function teamShareWords(share: Pick<TeamEnvShare, 'name' | 'projectName' | 'keys'>): string {
  const n = share.keys.length;
  return `${share.name} shared ${n === 1 ? 'a new value' : `${n} new values`} for ${share.projectName}`;
}

/** "STRIPE_KEY (replaces yours), SENTRY_DSN in .env". */
export function teamShareDetail(keys: readonly TeamEnvSharedKey[]): string {
  const byPath = new Map<string, string[]>();
  for (const k of keys) byPath.set(k.path, [...(byPath.get(k.path) ?? []), `${k.key}${k.yoursChanged ? ' (replaces your change)' : k.replaces ? ' (replaces yours)' : ''}`]);
  return [...byPath].map(([p, names]) => `${keyList(names, 6)} in ${wantPlace({ path: p })}`).join(' · ');
}

/** What a project's team view adds up to, for the bar above its variables. */
export function teamEnvCounts(keys: readonly TeamEnvKeyStatus[]): Readonly<Record<TeamEnvKeyState, number>> {
  const out: Record<TeamEnvKeyState, number> = { same: 0, newer: 0, differs: 0, 'only-you': 0, theirs: 0 };
  for (const k of keys) out[k.state] += 1;
  return out;
}

/** One key's status in words (a mark's tip). */
export function teamKeyWords(k: TeamEnvKeyStatus): string {
  const names = (rel: TeamEnvRelation): string[] => k.peers.filter((p) => p.rel === rel).map((p) => p.name);
  const lacking = names('missing');
  const without = lacking.length ? ` ${keyList(lacking)} ${lacking.length === 1 ? 'doesn’t' : 'don’t'} have it.` : '';
  switch (k.state) {
    case 'same':
      return `The same for ${keyList(['you', ...names('same')])}.${without}`;
    case 'newer':
      return `${k.from?.name ?? 'A teammate'} shared a newer value${k.changedHere ? '; yours is a change made here' : ''}.`;
    case 'differs':
      return `${k.changedHere ? 'Changed here and not shared. ' : ''}Differs from ${keyList([...names('differs'), ...names('older'), ...names('newer')])}’s.${without}`;
    case 'only-you':
      return 'Only you have this: share it so your team has it too.';
    case 'theirs':
      return `${keyList(names('theirs'))} ${names('theirs').length === 1 ? 'has' : 'have'} it, and you don’t.`;
  }
}
