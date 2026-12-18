import { askLine, plainText, projectHint, slackBrief, withoutMention } from './brief.js';
import type { SlackMention } from './model.js';
import { type Me, type MentionRef, type TeamApp, mentionId } from './protocol.js';
import { STARTED, WAIT_MAX_MS } from './roster.js';
import type { SlackMessage, SlackWeb } from './web.js';

/**
 * Starting a mention on this computer (docs/slack.md, What happens on your computer): read it from
 * Slack (never from the frame that brought it), make sure your own Slack account wrote it, find
 * its project, and start a worktree on the thread, or pass a follow-up to the chat the thread
 * already has. The bot says in the thread what happened.
 */

export interface WorkPorts {
  readonly web: SlackWeb;
  readonly app: TeamApp;
  readonly me: Me;
  /** Your projects here, by name. */
  readonly projects: () => readonly string[];
  readonly channels: Readonly<Record<string, string>>;
  readonly defaultProject: string | null;
  /** Start a worktree in `project` with `brief` as its first message. → its chat (`ws:<id>`). */
  readonly start: (project: string, brief: string, ask: string) => Promise<string | undefined>;
  /** Send `text` into a chat that's still here. → false: it's gone. */
  readonly follow: (chat: string, text: string) => boolean;
  /** The thread's chat, if a mention there started one. */
  readonly threadChat: (key: string) => string | undefined;
  readonly remember: (key: string, chat: string) => void;
  /** A link that opens a chat in Beluga. */
  readonly chatLink: (chat: string) => string | undefined;
  /** This computer, by name ("Mia's MacBook Pro"). */
  readonly computer: string;
  readonly names: (user: string) => Promise<string>;
  readonly channelName: (channel: string) => Promise<string>;
}

/** What a mention came to, for the page's list. */
export type Outcome = Omit<SlackMention, 'id' | 'at'>;

/** Verified: the mention's own message in Slack, and the thread it is in (oldest first). */
export interface Verified {
  readonly message: SlackMessage;
  readonly thread: readonly SlackMessage[];
}

/** The thread a mention belongs to (`<channel>:<first ts>`). */
export const threadKey = (m: MentionRef): string => `${m.channel}:${m.thread ?? m.ts}`;

/** A mention older than this isn't started (one that waited for you in Slack lasts as long). */
export const MENTION_MAX_AGE_MS = WAIT_MAX_MS;

/**
 * Read the mention from Slack: undefined unless `me` wrote it, it mentions the bot (or is a direct
 * message to it), and it's recent. A friend's Beluga can pass on any ids; only a real, fresh ask of
 * yours starts work.
 */
export async function verify(web: SlackWeb, m: MentionRef, me: Me, botUser: string, now: number = Date.now()): Promise<Verified | undefined> {
  if (m.user !== me.user || now - Number(m.ts) * 1000 > MENTION_MAX_AGE_MS) return undefined;
  const thread = await web.replies(m.channel, m.thread ?? m.ts);
  const message = thread.find((x) => x.ts === m.ts);
  if (!message || message.user !== me.user || message.bot_id || message.subtype) return undefined;
  const toBot = message.text.includes(`<@${botUser}>`) || message.text.includes(`<@${botUser}|`) || m.channel.startsWith('D');
  return toBot ? { message, thread } : undefined;
}

/** Text from Slack people put back into a message of the bot's: no mentions, links or channel pings of theirs. */
export const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Whether the bot already said it started this mention (another computer, or before a restart). */
export function alreadyStarted(v: Verified, m: MentionRef, botUser: string): boolean {
  return v.thread.some((x) => (x.user === botUser || Boolean(x.bot_id)) && x.metadata?.event_type === STARTED && x.metadata.event_payload['ts'] === m.ts);
}

/** Which project the mention goes to: the one it names, its channel's, the default, or the only one. */
export function projectFor(ask: string, channel: string, p: Pick<WorkPorts, 'channels' | 'defaultProject'>, projects: readonly string[]): string | undefined {
  const named = projectHint(ask, projects);
  if (named) return named;
  const mapped = p.channels[channel];
  if (mapped && projects.includes(mapped)) return mapped;
  if (p.defaultProject && projects.includes(p.defaultProject)) return p.defaultProject;
  return projects.length === 1 ? projects[0] : undefined;
}

/** Start (or follow up) a verified mention here. */
export async function startHere(p: WorkPorts, m: MentionRef, v: Verified): Promise<Outcome> {
  const thread = m.thread ?? m.ts;
  const names = new Map<string, string>();
  const nameOf = async (user: string): Promise<string> => {
    if (!names.has(user)) names.set(user, await p.names(user).catch(() => user));
    return names.get(user)!;
  };
  for (const u of new Set(v.thread.map((x) => x.user).filter((u): u is string => Boolean(u)))) await nameOf(u);
  const plain = (text: string): string => plainText(text, (id) => names.get(id));
  const ask = plain(withoutMention(v.message.text, p.app.botUser));
  const where = await p.channelName(m.channel).catch(() => m.channel);
  const line = askLine(ask);
  const who = esc(p.me.name);
  const on = esc(p.computer);
  const reply = (text: string): Promise<unknown> => p.web.post(m.channel, text, { thread }).catch(() => undefined);
  // The bot claims the mention in the thread before anything starts: another computer, a retry or the mailbox sees it and starts nothing.
  const claim = await p.web.post(m.channel, `Starting for ${who} on ${on}…`, { thread, metadata: { event_type: STARTED, event_payload: { ts: m.ts } } }).catch(() => undefined);
  const say = (text: string): Promise<unknown> => (claim ? p.web.update(claim.channel, claim.ts, text, { metadata: { event_type: STARTED, event_payload: { ts: m.ts } } }).catch(() => reply(text)) : reply(text));
  const open = (chat: string): string => {
    const link = p.chatLink(chat);
    return link ? ` (<${link}|open in Beluga>)` : '';
  };

  // A follow-up in a thread that has its chat: it goes there.
  const key = threadKey(m);
  const known = p.threadChat(key);
  if (known && p.follow(known, `${p.me.name} in Slack: ${ask}`)) {
    await say(`Sent to the same chat on ${on}${open(known)}.`);
    return { where, text: line, state: 'followed', chat: known };
  }

  const projects = p.projects();
  const project = projectFor(ask, m.channel, p, projects);
  if (!project) {
    const list = projects.slice(0, 8).map((x) => `\`${esc(x)}\``).join(', ');
    await say(projects.length ? `Which project? Mention me again with its name, like “@Beluga fix this in ${esc(projects[0]!)}”. Projects on ${on}: ${list}.` : `${on} has no projects in Beluga yet. Add one in Beluga, then mention me again.`);
    return { where, text: line, state: 'waiting', why: 'Asked which project' };
  }

  const brief = slackBrief({
    ask,
    asker: p.me.name,
    where,
    thread: v.thread.map((x) => ({ who: x.user ? (names.get(x.user) ?? x.user) : 'Beluga', text: plain(x.text), ts: x.ts, bot: Boolean(x.bot_id) || x.user === p.app.botUser })),
  });
  let chat: string | undefined;
  try {
    chat = await p.start(project, brief, ask);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await say(`Couldn’t start on ${on}. Open Beluga there to see why.`);
    return { where, text: line, state: 'refused', why };
  }
  if (!chat) {
    await say(`Couldn’t start on ${on}: the worktree couldn’t be made.`);
    return { where, text: line, state: 'refused', why: 'The worktree couldn’t be made' };
  }
  p.remember(key, chat);
  await say(`On it for ${who}, in \`${esc(project)}\` on ${on}${open(chat)}.`);
  return { where, text: line, state: 'started', chat };
}

export { mentionId };
