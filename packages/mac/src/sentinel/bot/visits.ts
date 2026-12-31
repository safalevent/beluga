import type { AppState } from '@beluga/core/store.js';
import type { Notice } from '@beluga/core/work-store.js';
import { botChannel, botOf } from '@beluga/core/sentinel/bot.js';
import { withoutMarks } from '@beluga/core/sentinel/ends.js';
import { type Sentinel, firstLine } from '@beluga/core/sentinel/model.js';

/**
 * Who comes by, and with what (docs/sentinel-bots.md, One comes by): a question first, then the newest
 * thing each of them said that you didn't hear of yet. Never while you are among them, never one twice,
 * and never what you already saw where they are, or whose notification you read or cleared. Pure.
 */
export interface Visit {
  /** The same visit is made once. */
  readonly key: string;
  readonly sentinelId: string;
  readonly text: string;
  readonly at: number;
  /** A question: its answers come along. */
  readonly askId?: string;
  /** The run it tells of, for the numbers it kept. */
  readonly runId?: string;
  /** The number it is about. */
  readonly metric?: string;
  /** The thought that brought it. */
  readonly thought?: string;
  /** Its notification, by any of these keys (`noticesOf`). */
  readonly about: About;
}

/** What a message or a question is about, as its notification's key says it (core/sentinel: bot-voice.ts, sentinels.ts). */
interface About {
  readonly askId?: string;
  readonly runId?: string;
  readonly thoughtId?: string;
  readonly endId?: string;
}

/** Where you see them anyway: who asks is in the list there, and what they said a click away. */
export const amongThem = (view: AppState['view']): boolean => view.kind.startsWith('sentinel') || view.kind === 'dashboard';

/** News waits this long for you to be back (a weekend away). */
const HELD_MS = 3 * 86_400_000;
/** When you are back, at most this many come with news, one after the other. The others wait in the bell. */
export const COME_AT_ONCE = 3;
const WORDS = 180;

type Seen = Pick<AppState, 'log' | 'sentinel' | 'view' | 'inbox'>;
type Said = Extract<AppState['log'][number], { type: 'chat' }>;

/** Whether its news comes to the corner: as you set it there, else as its notifications are. */
export const newsComes = (s: Sentinel): boolean => botOf(s).visits ?? s.notify !== 'off';

/** The notifications about it. A question has its own, or else its run's; news has its thought's, its reminder's or its run's. */
export function noticesOf(about: About, inbox: readonly Notice[]): readonly Notice[] {
  const { askId, thoughtId, endId, runId } = about;
  const own = askId ? inbox.filter((n) => n.key === askId) : [];
  if (own.length) return own;
  if (thoughtId) return inbox.filter((n) => n.key === thoughtId);
  const id = endId ?? runId;
  return id ? inbox.filter((n) => n.key === id || n.key?.startsWith(`${id}:`)) : [];
}

/** What you dealt with once you click it or send it away: a question tells of its run too, and often only the run has a notification. */
export function dealtWith(about: About, inbox: readonly Notice[]): readonly Notice[] {
  const { askId, ...rest } = about;
  return [...new Set([...noticesOf(about, inbox), ...(askId ? noticesOf(rest, inbox) : [])])].filter((n) => !n.read);
}

/** You read its notification, here or on the phone: it needn't come by. */
export function isRead(about: About, inbox: readonly Notice[]): boolean {
  const found = noticesOf(about, inbox);
  return found.length > 0 && found.every((n) => n.read);
}

const aboutAsk = (ask: { readonly id: string; readonly runId?: string }): About => ({ askId: ask.id, ...(ask.runId ? { runId: ask.runId } : {}) });

const aboutSaid = (l: Said): About => {
  const { runId, thoughtId, endId } = l.bot ?? {};
  return { ...(runId ? { runId } : {}), ...(thoughtId ? { thoughtId } : {}), ...(endId ? { endId } : {}) };
};

/** The newest news of each of them, newest first. What one said before that is old: it never comes by. */
function newestNews(st: Seen, now: number): ReadonlyArray<{ readonly item: Sentinel; readonly said: Said }> {
  const byChannel = new Map(st.sentinel.items.map((s) => [botChannel(s.id), s]));
  const found = new Map<string, { readonly item: Sentinel; readonly said: Said }>();
  for (let i = st.log.length - 1; i >= 0 && found.size < byChannel.size; i--) {
    const l = st.log[i]!;
    if (l.type !== 'chat' || !l.bot || now - l.ts > HELD_MS) continue;
    const item = byChannel.get(l.channel);
    if (item && !found.has(item.id) && (l.bot.kind === 'run' || l.bot.kind === 'note')) found.set(item.id, { item, said: l });
  }
  return [...found.values()].sort((a, b) => b.said.ts - a.said.ts);
}

/** A run that waits for you is a question too: it comes whatever its news does. */
const waits = (st: Seen, l: Said): boolean => st.sentinel.runs.some((r) => r.id === l.bot?.runId && r.state === 'needs-you');

/** The news in front of you now, on the pod's page or a whale's own: it needn't come by any more, unless it waits for you. A dashboard shows numbers, not what they said. */
export function seenHere(st: Seen, been: ReadonlySet<string>, now: number): readonly string[] {
  const { view } = st;
  if (view.kind !== 'sentinel' && view.kind !== 'sentinel_page') return [];
  return newestNews(st, now).flatMap(({ item, said }) => (been.has(said.id) || waits(st, said) || (view.kind === 'sentinel_page' && view.id !== item.id) ? [] : [said.id]));
}

/** It may come to the corner at all: not one you told to stay away, nor somebody else's. */
const comes = (s: Sentinel | undefined): s is Sentinel => Boolean(s && botOf(s).visits !== false && s.from?.mine !== false);

/**
 * The news that still has to come by, newest first. From before the window opened (`opened`), only
 * what the bell still has unread: without that, nothing says you didn't hear of it.
 */
function waitingNews(st: Seen, been: ReadonlySet<string>, opened: number, now: number): ReturnType<typeof newestNews> {
  return newestNews(st, now).filter(({ item, said }) => {
    if (been.has(said.id) || !comes(item) || !(newsComes(item) || waits(st, said))) return false;
    const about = aboutSaid(said);
    return !isRead(about, st.inbox) && (said.ts > opened || noticesOf(about, st.inbox).length > 0);
  });
}

/** You are back and many have news: the ones that don't come by for it (one that waits for your answer always comes). */
export const tooMany = (st: Seen, been: ReadonlySet<string>, opened: number, now: number): readonly string[] =>
  waitingNews(st, been, opened, now)
    .filter(({ said }) => !waits(st, said))
    .slice(COME_AT_ONCE)
    .map(({ said }) => said.id);

/** What had a notification that is gone now: you cleared it, so it doesn't come by. */
export function clearedSince(before: readonly Notice[], st: Seen, now: number): readonly string[] {
  const left = new Set(st.inbox.map((n) => n.id));
  const gone = (about: About): boolean => {
    const had = noticesOf(about, before);
    return had.length > 0 && had.every((n) => !left.has(n.id));
  };
  const asks = (st.sentinel.chats?.chats ?? []).flatMap((c) => (c.ask && gone(aboutAsk(c.ask)) ? [c.ask.id] : []));
  return [...asks, ...newestNews(st, now).flatMap(({ said }) => (gone(aboutSaid(said)) ? [said.id] : []))];
}

export function nextVisit(st: Seen, been: ReadonlySet<string>, opened: number, now: number): Visit | undefined {
  if (amongThem(st.view)) return undefined;
  const items = new Map(st.sentinel.items.map((s) => [s.id, s]));
  const asks = (st.sentinel.chats?.chats ?? []).flatMap((c): Visit[] => {
    const s = c.sentinelId ? items.get(c.sentinelId) : undefined;
    if (!c.ask || !comes(s) || been.has(c.ask.id) || isRead(aboutAsk(c.ask), st.inbox)) return [];
    const { id, text, at, runId, metric, thought } = c.ask;
    return [{ key: id, sentinelId: s.id, text, at, askId: id, about: aboutAsk(c.ask), ...(runId ? { runId } : {}), ...(metric ? { metric } : {}), ...(thought ? { thought } : {}) }];
  });
  if (asks.length) return asks.sort((a, b) => b.at - a.at)[0];
  const news = waitingNews(st, been, opened, now)[0];
  if (!news) return undefined;
  const { item, said } = news;
  const { runId, metric, thought } = said.bot ?? {};
  return { key: said.id, sentinelId: item.id, text: firstLine(withoutMarks(said.text), WORDS), at: said.ts, about: aboutSaid(said), ...(runId ? { runId } : {}), ...(metric ? { metric } : {}), ...(thought ? { thought } : {}) };
}
