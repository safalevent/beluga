import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { Me, TeamApp } from './protocol.js';

/**
 * What the Slack bot keeps on this computer (docs/slack.md): ~/.beluga/slack.json, readable only
 * by you (0600), with the team's tokens. Screens and the state never get it (model.ts is what they
 * see). Your other computers get the same over your own encrypted channel.
 */

const Saved = z.object({
  app: TeamApp.nullable().default(null),
  appAt: z.number().int().nonnegative().default(0),
  me: Me.nullable().default(null),
  channels: z.record(z.string(), z.string()).default({}),
  defaultProject: z.string().nullable().default(null),
  prefsAt: z.number().int().nonnegative().default(0),
  /** Thread → the chat a mention there started (`<channel>:<thread ts>` → `ws:<id>`), for follow-ups and replies. */
  threads: z.record(z.string(), z.object({ chat: z.string(), at: z.number() })).default({}),
});
export type SlackSaved = z.infer<typeof Saved>;

export const emptySaved = (): SlackSaved => Saved.parse({});

/** Threads remembered at most (older ones go first). */
export const MAX_THREADS = 300;

export const slackFile = (home: string): string => path.join(home, 'slack.json');

export function loadSlack(file: string | null): SlackSaved {
  if (!file) return emptySaved();
  try {
    const parsed = Saved.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : emptySaved();
  } catch {
    return emptySaved();
  }
}

export function saveSlack(file: string | null, saved: SlackSaved): void {
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(saved, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

/** The thread map with `key` added (newest kept). */
export function withThread(threads: SlackSaved['threads'], key: string, chat: string, at: number): SlackSaved['threads'] {
  const entries = Object.entries({ ...threads, [key]: { chat, at } }).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_THREADS);
  return Object.fromEntries(entries);
}
