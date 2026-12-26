import type { AppState } from '@beluga/core/store.js';
import { botChannel, botOf } from '@beluga/core/sentinel/bot.js';
import { type Sentinel, firstLine } from '@beluga/core/sentinel/model.js';

/**
 * Who comes by, and with what (docs/sentinel-bots.md, One comes by): a question first, then the newest
 * thing each of them said since the window opened. Never while you are among them, never one twice,
 * and never what you already saw where they are. Pure.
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
}

/** Where you see them anyway: who asks is in the list there, and what they said a click away. */
export const amongThem = (view: AppState['view']): boolean => view.kind.startsWith('sentinel') || view.kind === 'dashboard';

/** News older than this isn't news. */
const FRESH_MS = 30 * 60_000;
const WORDS = 180;

type Seen = Pick<AppState, 'log' | 'sentinel' | 'view'>;
type Said = Extract<AppState['log'][number], { type: 'chat' }>;

/** Whether its news comes to the corner: as you set it there, else as its notifications are. */
export const newsComes = (s: Sentinel): boolean => botOf(s).visits ?? s.notify !== 'off';

/** The newest news of each of them, newest first. What one said before that is old: it never comes by. */
function freshNews(st: Seen, since: number, now: number): ReadonlyArray<{ readonly item: Sentinel; readonly said: Said }> {
  const byChannel = new Map(st.sentinel.items.map((s) => [botChannel(s.id), s]));
  const found = new Map<string, { readonly item: Sentinel; readonly said: Said }>();
  for (let i = st.log.length - 1; i >= 0; i--) {
    const l = st.log[i]!;
    if (l.type !== 'chat' || !l.bot) continue;
    if (l.ts <= since || now - l.ts > FRESH_MS) break;
    const item = byChannel.get(l.channel);
    if (item && !found.has(item.id) && (l.bot.kind === 'run' || l.bot.kind === 'note')) found.set(item.id, { item, said: l });
  }
  return [...found.values()];
}

/** A run that waits for you is a question too: it comes whatever its news does. */
const waits = (st: Seen, l: Said): boolean => st.sentinel.runs.some((r) => r.id === l.bot?.runId && r.state === 'needs-you');

/** The news in front of you now, on the pod's page or a whale's own: it needn't come by any more, unless it waits for you. A dashboard shows numbers, not what they said. */
export function seenHere(st: Seen, been: ReadonlySet<string>, since: number, now: number): readonly string[] {
  const { view } = st;
  if (view.kind !== 'sentinel' && view.kind !== 'sentinel_page') return [];
  return freshNews(st, since, now).flatMap(({ item, said }) => (been.has(said.id) || waits(st, said) || (view.kind === 'sentinel_page' && view.id !== item.id) ? [] : [said.id]));
}

export function nextVisit(st: Seen, been: ReadonlySet<string>, since: number, now: number): Visit | undefined {
  if (amongThem(st.view)) return undefined;
  const items = new Map(st.sentinel.items.map((s) => [s.id, s]));
  const comes = (s: Sentinel | undefined): s is Sentinel => Boolean(s && botOf(s).visits !== false && s.from?.mine !== false);
  const asks = (st.sentinel.chats?.chats ?? []).flatMap((c): Visit[] => {
    const s = c.sentinelId ? items.get(c.sentinelId) : undefined;
    return c.ask && comes(s) && !been.has(c.ask.id) ? [{ key: c.ask.id, sentinelId: s.id, text: c.ask.text, at: c.ask.at, askId: c.ask.id, ...(c.ask.runId ? { runId: c.ask.runId } : {}), ...(c.ask.metric ? { metric: c.ask.metric } : {}), ...(c.ask.thought ? { thought: c.ask.thought } : {}) }] : [];
  });
  if (asks.length) return asks.sort((a, b) => b.at - a.at)[0];
  const news = freshNews(st, since, now).find(({ item, said }) => !been.has(said.id) && comes(item) && (newsComes(item) || waits(st, said)));
  if (!news) return undefined;
  const { item, said } = news;
  const { runId, metric, thought } = said.bot ?? {};
  return { key: said.id, sentinelId: item.id, text: firstLine(said.text, WORDS), at: said.ts, ...(runId ? { runId } : {}), ...(metric ? { metric } : {}), ...(thought ? { thought } : {}) };
}
