import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * What the connectors keep on this computer: ~/.beluga/outside.json, readable only by you (0600),
 * with the tokens. Screens and the state never get it (model.ts is what they see). Your other
 * computers get the same over your own encrypted channel, so an app connected on one works from all.
 */

const Person = z.object({ id: z.string().min(1), name: z.string() });
export type Person = z.infer<typeof Person>;

const RepoSchema = z.object({
  /** The project it was picked by, on the computer it was picked on: a repository is known by its host, owner and name. */
  projectId: z.string().min(1).optional(),
  host: z.string().min(1),
  owner: z.string().min(1),
  repo: z.string().min(1),
  public: z.literal(true).optional(),
  /** The newest comment seen there, by GitHub's clock (ms): none before the first look. */
  issues: z.number().optional(),
  pulls: z.number().optional(),
});
export type SavedRepo = z.infer<typeof RepoSchema>;

const BotSchema = z.object({
  token: z.string().min(1),
  bot: Person,
  me: Person.optional(),
  /** Servers and groups you wrote to the bot in: only there may others ask. */
  places: z.array(z.string()).default([]),
  /** Telegram: the next update to ask for. */
  offset: z.number().int().optional(),
});
export type SavedBot = z.infer<typeof BotSchema>;

/** The same repository on every computer of yours, whatever its project is called there. */
export const repoKey = (r: Pick<SavedRepo, 'host' | 'owner' | 'repo'>): string => `${r.host}/${r.owner}/${r.repo}`.toLowerCase();

const GitHubSchema = z.object({ me: Person, repos: z.array(RepoSchema).default([]) });
const LinearSchema = z.object({ key: z.string().min(1), me: Person, workspace: z.string().optional(), since: z.number().optional() });
const At = z.number().int().nonnegative();
/** Whether a factory may answer with these connections while your computers are off, and which (factory/talk-home.ts). */
const TalkSchema = z.object({ factory: z.string().max(200), at: At });

const SavedSchema = z.object({
  github: GitHubSchema.optional().catch(undefined),
  linear: LinearSchema.optional().catch(undefined),
  discord: BotSchema.optional().catch(undefined),
  telegram: BotSchema.optional().catch(undefined),
  /** When each app was connected, changed or disconnected: the newest counts on all your computers, a disconnect too. */
  at: z.record(z.string(), At).default({}).catch({}),
  talk: TalkSchema.optional().catch(undefined),
  /** Another computer of yours has these too, so it may have read on while this one was off. */
  others: z.literal(true).optional().catch(undefined),
  /** `<app>:<message>` taken lately, oldest first. */
  taken: z.array(z.string()).default([]).catch([]),
  /** `<app>:<conversation>` → the whale talked to last there. */
  last: z.record(z.string(), z.string()).default({}).catch({}),
});
export type OutsideSaved = z.infer<typeof SavedSchema>;

export const outsideFile = (home: string): string => path.join(home, 'outside.json');
export const nothingSaved = (): OutsideSaved => SavedSchema.parse({});

/** No file yet: nothing is connected. One that can't be read is put aside, never written over; its error could quote a token, so nothing says it. */
export function loadOutside(file: string | null): OutsideSaved {
  if (!file || !existsSync(file)) return nothingSaved();
  try {
    return SavedSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    try {
      renameSync(file, `${file}.broken`);
    } catch {
      // It stays where it is: the next save replaces it.
    }
    return nothingSaved();
  }
}

export function saveOutside(file: string | null, saved: OutsideSaved): void {
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

// ---- your other computers

/** What one of your computers tells the others: all of it when they meet, else what changed. */
export const SharedOutside = z.object({
  at: z.record(z.string(), At).optional(),
  github: GitHubSchema.nullable().optional(),
  linear: LinearSchema.nullable().optional(),
  discord: BotSchema.nullable().optional(),
  telegram: BotSchema.nullable().optional(),
  taken: z.array(z.string().max(400)).max(1_000).optional(),
  last: z.record(z.string(), z.string()).optional(),
  talk: TalkSchema.optional(),
});
export type SharedOutside = z.infer<typeof SharedOutside>;

export const TAKEN_KEPT = 1_000;
export const LAST_KEPT = 300;
export const PLACES_KEPT = 200;
const APPS = ['github', 'linear', 'discord', 'telegram'] as const;

/** One connected before times were kept counts as older than any change since. */
export const atOf = (s: OutsideSaved, app: (typeof APPS)[number]): number => s.at[app] ?? (s[app] ? 1 : 0);
const accountOf = (x: OutsideSaved[(typeof APPS)[number]] | null): string => (!x ? '' : 'bot' in x ? x.bot.id : x.me.id);
const latest = (a?: number, b?: number): number | undefined => (a === undefined ? b : b === undefined ? a : Math.max(a, b));
const having = <K extends string>(key: K, v: number | undefined): { [P in K]?: number } => (v === undefined ? {} : ({ [key]: v }) as { [P in K]?: number });

/** The connection that counts, with how far either of them has read: nothing is answered again, or passed over. */
function withReach<T extends NonNullable<OutsideSaved[(typeof APPS)[number]]>>(wins: T, other: T): T {
  if ('repos' in wins && 'repos' in other) {
    const read = new Map(other.repos.map((r) => [repoKey(r), r]));
    return { ...wins, repos: wins.repos.map((r) => ({ ...r, ...having('issues', latest(r.issues, read.get(repoKey(r))?.issues)), ...having('pulls', latest(r.pulls, read.get(repoKey(r))?.pulls)) })) };
  }
  if ('key' in wins && 'key' in other) return { ...wins, ...having('since', latest(wins.since, other.since)) };
  if ('bot' in wins && 'bot' in other) return { ...wins, places: [...new Set([...other.places, ...wins.places])].slice(-PLACES_KEPT), ...having('offset', latest(wins.offset, other.offset)) };
  return wins;
}

/** What this computer keeps once it heard another of yours: per app the newest connection, and what either has read or answered. */
export function mergedOutside(mine: OutsideSaved, theirs: SharedOutside): OutsideSaved {
  const apps = Object.fromEntries(
    APPS.map((app) => {
      const own = mine[app];
      const its = theirs[app];
      if (its === undefined) return [app, own];
      const [a, b] = [atOf(mine, app), theirs.at?.[app] ?? (its ? 1 : 0)];
      // At the same time: the same one on both computers.
      const newer = b > a || (b === a && accountOf(its) > accountOf(own ?? null));
      const [wins, other] = newer ? [its, own] : [own, its];
      return [app, wins && other && accountOf(wins) === accountOf(other) ? withReach(wins, other) : (wins ?? undefined)];
    }),
  );
  const at = Object.fromEntries(APPS.flatMap((app) => ((t) => (t ? [[app, t]] : []))(Math.max(atOf(mine, app), theirs[app] === undefined ? 0 : (theirs.at?.[app] ?? 0)))));
  const known = new Set(mine.taken);
  const { talk: _talk, ...rest } = mine;
  const talk = theirs.talk && theirs.talk.at > (mine.talk?.at ?? -1) ? theirs.talk : mine.talk;
  return {
    ...rest,
    ...apps,
    at,
    taken: [...mine.taken, ...(theirs.taken ?? []).filter((k) => !known.has(k))].slice(-TAKEN_KEPT),
    last: Object.fromEntries(Object.entries({ ...mine.last, ...theirs.last }).slice(-LAST_KEPT)),
    ...(talk ? { talk } : {}),
  } as OutsideSaved;
}

/** All of it, as another computer of yours gets it. */
export const sharedOutside = (s: OutsideSaved): SharedOutside => ({
  at: s.at,
  ...Object.fromEntries(APPS.map((app) => [app, s[app] ?? null])),
  taken: s.taken,
  last: s.last,
  ...(s.talk ? { talk: s.talk } : {}),
});
