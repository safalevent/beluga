import { z } from 'zod';
import { type OutsideAsk, OutsideRefusal } from '../../sentinel/outside.js';
import { plainText, withoutMention } from '../brief.js';
import { type Reactions, type SlackMsg } from '../reactions.js';
import { toMrkdwn } from '../report.js';
import type { SlackMessage, SlackWeb } from '../web.js';

/**
 * Someone writes to a whale in Slack: who they are is read from Slack by the user id of the event,
 * never from the words. Your own linked account is its owner. A bot (so another whale too), a guest or
 * someone from another organization gets no answer at all. The rest is the one rule in
 * core/sentinel/outside.ts. The answer goes in the thread.
 */

const SlackId = /^[A-Z0-9]{2,30}$/;
const EventPayload = z.object({
  team_id: z.string(),
  event: z.object({ type: z.string(), user: z.string().regex(SlackId), text: z.string().default(''), ts: z.string().max(40), thread_ts: z.string().max(40).optional(), channel: z.string().regex(SlackId), channel_type: z.string().optional(), bot_id: z.string().optional(), subtype: z.string().optional() }),
});

export interface Said {
  readonly channel: string;
  readonly ts: string;
  readonly thread?: string;
  readonly user: string;
  readonly text: string;
}

/** What a person said to it, from its app's events; undefined for all else (bots, edits, joins, another workspace). */
export function saidTo(payload: unknown, team: string, botUser: string): Said | undefined {
  const p = EventPayload.safeParse(payload);
  if (!p.success || p.data.team_id !== team) return undefined;
  const e = p.data.event;
  if (e.bot_id || e.user === botUser || (e.subtype && e.subtype !== 'file_share')) return undefined;
  if (e.type !== 'app_mention' && !(e.type === 'message' && e.channel_type === 'im')) return undefined;
  return { channel: e.channel, ts: e.ts, ...(e.thread_ts && e.thread_ts !== e.ts ? { thread: e.thread_ts } : {}), user: e.user, text: e.text };
}

/** Where an answer goes: the message and its thread, as another computer of yours is told them. */
export const SaidIn = z.object({ channel: z.string().regex(SlackId), ts: z.string().max(40), thread: z.string().max(40).optional() });

export interface TalkDeps {
  readonly web: SlackWeb;
  readonly reactions: Reactions;
  readonly team: string;
  readonly botUser: string;
  /** Your own account there (none: nobody is its owner, so nobody's words are a turn). */
  readonly me: string | undefined;
  readonly took: (key: string) => boolean;
  readonly hear: (ask: OutsideAsk) => Promise<string | undefined>;
  readonly paused: () => boolean;
  /** This answer goes out now: written down first. → whether it still may. */
  readonly posting?: (key: string, text: string) => boolean;
  readonly log: (line: string) => void;
}

const THREAD_READ = 100;

async function saidBefore(d: TalkDeps, m: Said): Promise<string> {
  if (!m.thread) return '';
  const thread: readonly SlackMessage[] = await d.web.replies(m.channel, m.thread, THREAD_READ).catch(() => []);
  const names = new Map<string, string>();
  for (const u of new Set(thread.flatMap((x) => (x.user ? [x.user] : [])))) names.set(u, await d.web.userName(u).catch(() => u));
  return thread
    .filter((x) => x.ts !== m.ts && x.text.trim())
    .map((x) => `${x.user === d.botUser ? 'You' : ((x.user && names.get(x.user)) ?? 'An app')}: ${plainText(x.text, (u) => names.get(u))}`)
    .join('\n');
}

export async function talk(d: TalkDeps, whale: string, m: Said): Promise<void> {
  const key = `${m.channel}:${m.ts}`;
  if (d.took(key)) return;
  const who = await d.web.member(m.user, d.team);
  if (!who.ok) return;
  const msg: SlackMsg = { channel: m.channel, ts: m.ts };
  const thread = m.thread ?? m.ts;
  if (d.paused()) {
    await d.web.postEphemeral(m.channel, m.user, 'Beluga is paused for Slack right now. Try again later.', m.thread ? { thread } : {}).catch(() => undefined);
    return;
  }
  void d.reactions.set(msg, 'heard');
  const answer = async (text: string, end: 'done' | 'failed'): Promise<void> => {
    if (d.posting?.(key, text) === false) return void d.reactions.clear(msg);
    await d.web.post(m.channel, toMrkdwn(text), { thread });
    void d.reactions.set(msg, end);
  };
  try {
    const text = plainText(withoutMention(m.text, d.botUser));
    if (!text.trim()) return await answer('Yes? Tell me what you want to know.', 'done');
    const [place, url, before] = await Promise.all([d.web.channel(m.channel).catch(() => undefined), d.web.permalink(m.channel, m.ts), saidBefore(d, m)]);
    void d.reactions.set(msg, 'working');
    const where = m.channel.startsWith('D') ? 'a direct message' : place?.name ? `#${place.name}` : undefined;
    const said = await d.hear({ app: 'slack', key, whale, text, who: who.name, owner: m.user === d.me, to: { channel: m.channel, ts: m.ts, ...(m.thread ? { thread: m.thread } : {}) }, ...(where ? { where } : {}), ...(url ? { url } : {}), ...(before ? { thread: before } : {}) });
    if (said === undefined) return void d.reactions.clear(msg);
    await answer(said, 'done');
  } catch (e) {
    if (!(e instanceof OutsideRefusal)) d.log(`whale ${whale}: ${String(e)}`);
    await answer(e instanceof OutsideRefusal ? e.message : 'That didn’t work. My owner can see why in Beluga.', 'failed').catch((x: unknown) => {
      d.log(`whale ${whale}: ${String(x)}`);
      void d.reactions.set(msg, 'failed');
    });
  }
}
