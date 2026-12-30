import { z } from 'zod';
import { OUTSIDE_APPS } from '../../shared/outside.js';

/**
 * What a computer and the factory that covers for it tell each other so that the whales post and answer
 * from there while the computers are off (docs/factory.md, They answer from there too). The computer
 * gives the connections (`sentinel.coverTalk`), once you turned that on, and says each time how far it
 * read. The factory answers what was said there meanwhile, and keeps it until the computer has it.
 *
 * The keys are picked one by one into a shape of their own (cover-talk-keys.ts). The Slack key that
 * makes apps is in none of it: this file has no field for it. Browser-safe: zod only.
 */

export const TALK_SAID_MAX = 200;
export const WHALES_MAX = 100;
export const REPOS_MAX = 40;

const id = z.string().min(1).max(100);
const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Secret = z.string().min(1).max(500);
const Person = z.object({ id: z.string().min(1).max(200), name: z.string().max(200) });
const Repo = z.object({ host: z.string().min(1).max(200), owner: z.string().min(1).max(200), repo: z.string().min(1).max(200), public: z.literal(true).optional() });
export const Bot = z.object({ token: Secret, bot: Person, me: Person.optional() });
const SlackBot = z.string().regex(/^xoxb-[A-Za-z0-9-]{8,400}$/);
const SlackApp = z.string().regex(/^xapp-[A-Za-z0-9-]{8,400}$/);

/** What the factory needs to talk for these whales. */
export const TalkKeys = z.object({
  github: z.object({ me: Person, repos: z.array(Repo).max(REPOS_MAX) }).optional(),
  linear: z.object({ key: Secret, me: Person }).optional(),
  discord: Bot.optional(),
  telegram: Bot.optional(),
  slack: z
    .object({
      team: z.string().max(30),
      botUser: z.string().max(30),
      /** @Beluga's, for a whale that has no user of its own. */
      botToken: SlackBot.optional(),
      postsAs: z.boolean(),
      me: z.object({ user: z.string().max(30), name: z.string().max(200) }).optional(),
      apps: z.array(z.object({ id, name: z.string().max(80), botUser: z.string().max(30), botToken: SlackBot, appToken: SlackApp })).max(WHALES_MAX),
      reports: z.array(z.object({ whale: id, channel: z.object({ id: z.string().max(30), name: z.string().max(200) }) })).max(WHALES_MAX),
    })
    .optional(),
  /** Every whale that is let somewhere, by name: one that has no copy there is known, and says so. */
  whales: z.array(z.object({ id, name: z.string().max(200), job: z.string().max(200), apps: z.array(z.enum(OUTSIDE_APPS)), others: z.boolean() })).max(WHALES_MAX),
});
export type TalkKeys = z.infer<typeof TalkKeys>;

/** How far the accounts were read, what was taken, and which whale each conversation is with. */
export const TalkSeen = z.object({
  taken: z.array(z.string().max(400)).max(1_000).default([]),
  last: z.record(z.string().max(400), id).default({}),
  repos: z.array(z.object({ key: z.string().max(700), issues: Ts.optional(), pulls: Ts.optional() })).max(REPOS_MAX).optional(),
  linear: Ts.optional(),
  discord: z.array(z.string().max(100)).max(200).optional(),
  telegram: z.object({ offset: z.number().int().optional(), places: z.array(z.string().max(100)).max(200) }).optional(),
});
export type TalkSeen = z.infer<typeof TalkSeen>;

export const CoverTalk = z.object({
  v: z.literal(1),
  computer: z.string().regex(/^[0-9a-f]{8,64}$/),
  /** You turned it on (`at`: when it was turned on or off; an older word doesn't undo a newer one). */
  on: z.boolean(),
  at: Ts,
  /** Which keys it should have. */
  stamp: z.string().max(64).optional(),
  keys: TalkKeys.optional(),
  seen: TalkSeen.optional(),
  /** What was said there, by its ids, that this computer has on its disk now. */
  took: z.array(id).max(TALK_SAID_MAX * 2).optional(),
});
export type CoverTalk = z.infer<typeof CoverTalk>;

/** One message somebody wrote to a whale while the factory talked, and what came of it. */
const Said = z.object({
  id: z.string().regex(/^q_[a-z0-9]{8,40}$/),
  at: Ts,
  app: z.enum(OUTSIDE_APPS),
  /** The message's own id in that app. */
  key: z.string().min(1).max(400),
  whale: id,
  who: z.string().max(200),
  owner: z.boolean(),
  text: z.string().max(4_000),
  where: z.string().max(200).optional(),
  url: z.string().max(1_000).regex(/^https?:\/\//).optional().catch(undefined),
  thread: z.string().max(12_000).optional(),
  to: z.unknown().optional(),
  /** What it answered there, and when. */
  answer: z.string().max(8_000).optional(),
  answeredAt: Ts.optional(),
  /** Not answered, or only said that the computer would: it is this computer's to do. */
  left: z.literal(true).optional(),
  /** Its own job runs there for it already. */
  doing: z.literal(true).optional().catch(undefined),
});
export type TalkSaid = z.infer<typeof Said>;

const Heard = z.object({
  v: z.literal(1),
  /** It doesn't have these keys: they come with the next word. */
  want: z.boolean(),
  /** You aren't signed in to GitHub there as who you are here: it waits for the computer. */
  github: z.literal('sign-in').optional().catch(undefined),
  said: z.array(z.unknown()).max(TALK_SAID_MAX).catch([]),
  seen: TalkSeen.optional().catch(undefined),
  /** Runs whose report is in its channel, and those it may be in. */
  posted: z.array(id).max(1_000).catch([]),
  maybe: z.array(id).max(1_000).catch([]),
});
export interface TalkHeard extends Omit<z.infer<typeof Heard>, 'said'> {
  readonly said: readonly TalkSaid[];
}

/** What the factory answered, each message read by itself. */
export function talkHeardIn(raw: unknown): TalkHeard {
  const { said, ...rest } = Heard.parse(raw);
  return { ...rest, said: said.flatMap((x) => ((r) => (r.success ? [r.data] : []))(Said.safeParse(x))) };
}

const BACK = 'when your computer is back';
/** What a whale says there when it can't answer from the factory: each of the first five is then its owner's computer's to do. */
export const TALK_WORDS = {
  notHere: `I can’t do that from here. I’ll do it ${BACK}.`,
  takesMore: `I’ll do that ${BACK}.`,
  noSignIn: `I’m not signed in here, so I can’t look right now. I’ll answer ${BACK}.`,
  noPlan: `Your plan is nearly used up right now. I’ll answer ${BACK}.`,
  notDone: `I couldn’t finish that here. I’ll answer ${BACK}.`,
  others: 'I can’t answer right now. Try again later.',
} as const;
