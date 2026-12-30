import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

/**
 * ~/.beluga/slack-whales.json (0600): the team app's user token, and each whale's own app with its
 * tokens. A file and a message of their own, apart from the team's app (files.ts, protocol.ts): what a
 * teammate's Beluga gets is built from those, so nothing here can go along. Only your own computers
 * get it, over your own channel.
 */

const Token = (prefix: string): z.ZodString => z.string().regex(new RegExp(`^${prefix}-[A-Za-z0-9-]{8,400}$`));
const At = z.number().int().nonnegative();

/** The key that makes, changes and deletes whales' apps: one person's, in one workspace. */
export const Key = z.object({ team: z.string().max(30), user: z.string().max(30), name: z.string().max(120), token: Token('xoxp') });
export type Key = z.infer<typeof Key>;

export const STEPS = ['creating', 'unsure', 'made', 'approval', 'on', 'leaving', 'left', 'gone'] as const;
export type Step = (typeof STEPS)[number];

/** One whale's app. Each step is written down before the next one starts. */
export const WhaleApp = z.object({
  id: z.string().min(1).max(100),
  /** The newest one counts, on all your computers. */
  at: At,
  /** The computer that goes on with it (Kept.here). */
  by: z.string().max(60),
  team: z.string().max(30),
  step: z.enum(STEPS),
  name: z.string().max(80),
  appId: z.string().max(40).optional(),
  clientId: z.string().max(200).optional(),
  clientSecret: z.string().max(200).optional(),
  appToken: Token('xapp').optional(),
  botToken: Token('xoxb').optional(),
  botUser: z.string().max(30).optional(),
  /** Its name, job and look as Slack has them (service.ts lookKey). */
  look: z.string().max(1_000).optional(),
  icon: z.string().max(1_000).optional(),
  /** It said hello to its owner. */
  greeted: z.boolean().optional(),
  url: z.string().max(4_000).optional(),
  problem: z.string().max(500).optional(),
});
export type WhaleApp = z.infer<typeof WhaleApp>;

/** Where a whale's reports go (`channel` none: nowhere any more). */
export const Reports = z.object({ at: At, channel: z.object({ id: z.string().max(30), name: z.string().max(120) }).nullable() });
export type Reports = z.infer<typeof Reports>;

/** What your other computers get. */
export const Shared = z.object({ keyAt: At.default(0), key: Key.nullable().default(null), apps: z.record(z.string(), WhaleApp).default({}), reports: z.record(z.string(), Reports).default({}) });
export type Shared = z.infer<typeof Shared>;

const KeptSchema = Shared.extend({
  /** This computer among yours, in `by`. */
  here: z.string().max(60).default(() => randomUUID()),
  /** Apps two of your computers made for the same whale while apart: the one that isn't used is still to be deleted. */
  extra: z.array(z.string().max(40)).max(100).default([]),
});
export type Kept = z.infer<typeof KeptSchema>;

export const OWN_WHALES = 'slack.whales';
export const whalesFile = (home: string): string => path.join(home, 'slack-whales.json');
/** How long one that was taken out is remembered, so a computer that was off doesn't bring it back. */
const GONE_KEPT_MS = 90 * 24 * 60 * 60_000;

export function loadKept(file: string | null): Kept {
  const none = KeptSchema.parse({});
  if (!file) return none;
  try {
    const read = KeptSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return read.success ? read.data : none;
  } catch {
    return none;
  }
}

export function saveKept(file: string | null, kept: Kept): void {
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(kept, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

const newer = <T extends { readonly at: number }>(mine: Readonly<Record<string, T>>, theirs: Readonly<Record<string, T>>): Record<string, T> => {
  const taken = Object.entries(theirs).filter(([id, x]) => x.at > (mine[id]?.at ?? -1));
  return { ...mine, ...Object.fromEntries(taken) };
};

/** What this computer keeps once it heard another of yours: the newest of each. Of two apps for one whale, one stays. */
export function merged(mine: Kept, theirs: Shared, now: number): Kept {
  const apps = newer(mine.apps, theirs.apps);
  const twice = Object.entries(theirs.apps).flatMap(([id, t]) => {
    const m = mine.apps[id];
    return m?.appId && t.appId && m.appId !== t.appId ? [(apps[id] === t ? m : t).appId!] : [];
  });
  return {
    ...mine,
    ...(theirs.keyAt > mine.keyAt ? { keyAt: theirs.keyAt, key: theirs.key } : {}),
    apps: Object.fromEntries(Object.entries(apps).filter(([, a]) => a.step !== 'gone' || now - a.at < GONE_KEPT_MS)),
    reports: newer(mine.reports, theirs.reports),
    extra: [...new Set([...mine.extra, ...twice])].slice(-100),
  };
}

export const sharedOf = ({ keyAt, key, apps, reports }: Kept): Shared => ({ keyAt, key, apps, reports });

/** Every secret in it, to mask them out of text that leaves this computer. */
export const secretsOf = (k: Kept): string[] => [k.key?.token, ...Object.values(k.apps).flatMap((a) => [a.botToken, a.appToken, a.clientSecret])].filter((x): x is string => Boolean(x));
