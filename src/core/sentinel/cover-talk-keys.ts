import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { canonical } from '../../net/mesh/files.js';
import { OUTSIDE_APPS, type OutsideApp } from '../../shared/outside.js';
import { type OutsideSaved, repoKey } from '../outside/files.js';
import type { Kept } from '../slack/whales/kept.js';
import { botOf } from './bot.js';
import { type Bot, REPOS_MAX, type TalkKeys, type TalkSeen, WHALES_MAX } from './cover-talk.js';
import type { Sentinel } from './model.js';

/** The connections as the factory gets them (cover-talk.ts), and as its connectors keep them there. */

const TAKEN_TOLD = 300;
const LAST_TOLD = 300;

/** Slack as this computer has it, for the keys. */
export interface SlackForTalk {
  readonly team: string;
  readonly botUser: string;
  readonly postsAs: boolean;
  readonly botToken?: string;
  readonly me?: { readonly user: string; readonly name: string };
}

/** The connections as the factory gets them, each field picked by name. */
export function talkKeys(saved: OutsideSaved, whales: readonly Sentinel[], slack: SlackForTalk | undefined, kept: Pick<Kept, 'apps' | 'reports'> | undefined): TalkKeys {
  const there = whales.filter((w) => w.outside?.apps.length && !w.friend && !w.askedBy && !w.team && !w.from).slice(0, WHALES_MAX);
  const lets = (app: OutsideApp): boolean => there.some((w) => w.outside!.apps.includes(app));
  const { github, linear, discord, telegram } = saved;
  const person = (p: { readonly id: string; readonly name: string }): { id: string; name: string } => ({ id: p.id, name: p.name.slice(0, 200) });
  const bot = (b: NonNullable<OutsideSaved['discord']>): z.infer<typeof Bot> => ({ token: b.token, bot: person(b.bot), ...(b.me ? { me: person(b.me) } : {}) });
  const apps = Object.values(kept?.apps ?? {}).flatMap((a) => (a.step === 'on' && a.team === slack?.team && a.botToken && a.appToken && a.botUser ? [{ id: a.id, name: a.name, botUser: a.botUser, botToken: a.botToken, appToken: a.appToken }] : []));
  const reports = Object.entries(kept?.reports ?? {}).flatMap(([whale, r]) => (r.channel ? [{ whale, channel: { id: r.channel.id, name: r.channel.name } }] : []));
  return {
    ...(github?.repos.length && lets('github') ? { github: { me: person(github.me), repos: github.repos.slice(0, REPOS_MAX).map((r) => ({ host: r.host, owner: r.owner, repo: r.repo, ...(r.public ? { public: true as const } : {}) })) } } : {}),
    ...(linear && lets('linear') ? { linear: { key: linear.key, me: person(linear.me) } } : {}),
    ...(discord && lets('discord') ? { discord: bot(discord) } : {}),
    ...(telegram && lets('telegram') ? { telegram: bot(telegram) } : {}),
    ...(slack && (apps.length || reports.length)
      ? { slack: { team: slack.team, botUser: slack.botUser, postsAs: slack.postsAs, ...(slack.botToken && reports.length ? { botToken: slack.botToken } : {}), ...(slack.me ? { me: { user: slack.me.user, name: slack.me.name.slice(0, 200) } } : {}), apps: apps.slice(0, WHALES_MAX), reports: reports.slice(0, WHALES_MAX) } }
      : {}),
    whales: there.map((w) => ({ id: w.id, name: botOf(w).name.slice(0, 200), job: w.name.slice(0, 200), apps: [...w.outside!.apps], others: w.outside!.others })),
  };
}

/** The apps these keys are for, to say which. */
export const talkApps = (k: TalkKeys): OutsideApp[] => OUTSIDE_APPS.filter((app) => k[app] !== undefined);

export const stampOf = (k: TalkKeys): string => createHash('sha256').update(canonical(k)).digest('base64url').slice(0, 24);

/** How far these connections were read. */
export function seenOf(saved: OutsideSaved): TalkSeen {
  const { github, linear, discord, telegram } = saved;
  return {
    taken: saved.taken.slice(-TAKEN_TOLD),
    last: Object.fromEntries(Object.entries(saved.last).slice(-LAST_TOLD)),
    ...(github ? { repos: github.repos.slice(0, REPOS_MAX).map((r) => ({ key: repoKey(r), ...(r.issues === undefined ? {} : { issues: r.issues }), ...(r.pulls === undefined ? {} : { pulls: r.pulls }) })) } : {}),
    ...(linear?.since === undefined ? {} : { linear: linear.since }),
    ...(discord ? { discord: discord.places } : {}),
    ...(telegram ? { telegram: { places: telegram.places, ...(telegram.offset === undefined ? {} : { offset: telegram.offset }) } } : {}),
  };
}

/** The factory's own record of the connections, as its connectors read them (outside/files.ts). */
export const savedFrom = (k: TalkKeys, now: OutsideSaved): OutsideSaved => {
  const reach = new Map((now.github?.repos ?? []).map((r) => [repoKey(r), r]));
  const same = (was: OutsideSaved['discord'], b: z.infer<typeof Bot>): NonNullable<OutsideSaved['discord']> => ({ places: [], ...(was?.bot.id === b.bot.id ? { places: was.places, ...(was.offset === undefined ? {} : { offset: was.offset }) } : {}), ...b });
  return {
    at: {},
    taken: now.taken,
    last: now.last,
    ...(k.github ? { github: { me: k.github.me, repos: k.github.repos.map((r) => ({ ...reach.get(repoKey(r)), ...r })) } } : {}),
    ...(k.linear ? { linear: { ...k.linear, ...(now.linear?.me.id === k.linear.me.id && now.linear.since !== undefined ? { since: now.linear.since } : {}) } } : {}),
    ...(k.discord ? { discord: same(now.discord, k.discord) } : {}),
    ...(k.telegram ? { telegram: same(now.telegram, k.telegram) } : {}),
  };
};
