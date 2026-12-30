import { CREATURE_TINTS, type Mood, SPECIES, SPECIES_TINT, wearsFor } from '../../shared/creature.js';
import { cronDaily } from './cron.js';
import { newName } from './bot-names.js';
import { MANNERS, mannerOf } from './personality.js';
import { type Bot, type BotAsk, type RunSummary, type Sentinel, type SentinelState, type Trigger, isLive, lastRunOf, sentinelChatChannel, sentinelChatOf } from './model.js';

/**
 * Who a sentinel is (docs/sentinel-bots.md): its character and name, the conversation that is
 * its own, how it looks right now, and how long it remembers. Browser-safe: pure functions.
 */

export const BOT_NAME_MAX = 24;

/** The same number for the same text on every computer (FNV-1a). */
function hashOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** The least used of these so far, starting the look at `from` (so equals don't all land on the first). */
function rarest<T>(all: readonly T[], used: readonly T[], from: number): T {
  const count = (x: T): number => used.filter((u) => u === x).length;
  const turned = all.map((_, i) => all[(from + i) % all.length]!);
  return turned.reduce((best, x) => (count(x) < count(best) ? x : best));
}

/** Who a new sentinel is: its face, and the personality there are fewest of here. */
export function newBot(id: string, others: readonly Bot[], job?: string): Bot {
  return { ...newFace(id, others, job), manner: rarest(MANNERS, others.map(mannerOf), (hashOf(id) >>> 4) % MANNERS.length) };
}

/** What it is called and how it looks: a name nobody here has, the species and colour there are fewest of, and what suits its job. `job`: none yet, it dresses when it has one (`dressed`). */
function newFace(id: string, others: readonly Bot[], job?: string): Bot {
  const h = hashOf(id);
  const name = newName(h, others.map((b) => b.name));
  const species = rarest(SPECIES, others.map((b) => b.species), (h >>> 8) % SPECIES.length);
  // Its own colour, unless others here have it more than another.
  const me: Bot = { name, species, tint: rarest(CREATURE_TINTS, others.map((b) => b.tint), CREATURE_TINTS.indexOf(SPECIES_TINT[species])) };
  return job === undefined ? me : dressed(me, job);
}

/** It has a job now: it puts on what suits it, unless you or it chose already. */
export const dressed = (bot: Bot, job: string): Bot => (bot.wears ? bot : { ...bot, wears: wearsFor(job) ?? 'nothing' });

/** Who a sentinel is; one from an older Beluga (a factory's, say) has the same face everywhere, worked out from its id. */
export const botOf = (s: Pick<Sentinel, 'id' | 'bot'>): Bot => s.bot ?? newFace(s.id, []);

/** Sentinels from before they had characters get one each, oldest first, and talk as they did; the rest stay the same objects. */
export function withBots(items: readonly Sentinel[]): Sentinel[] {
  const made = new Map<string, Bot>();
  const known: Bot[] = items.flatMap((s) => (s.bot ? [s.bot] : []));
  for (const s of [...items].filter((x) => !x.bot).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    const bot = newFace(s.id, known, s.name);
    known.push(bot);
    made.set(s.id, bot);
  }
  return items.map((s) => (made.has(s.id) ? { ...s, bot: made.get(s.id)! } : s));
}

// ---------------------------------------------------------------- its own conversation

/** Its conversation is one of the Sentinel chats, with an id made from its own: the same before and after it is first used. */
export const botChatId = (sentinelId: string): string => `b${sentinelId.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 24);
export const botChannel = (sentinelId: string): string => sentinelChatChannel(botChatId(sentinelId));

/** The sentinel whose own conversation a channel is (none: the general Sentinel chat, or anything else). */
export function sentinelOfBotChannel(items: readonly Sentinel[], channel: string | undefined): Sentinel | undefined {
  const chat = sentinelChatOf(channel);
  return chat ? items.find((s) => botChatId(s.id) === chat) : undefined;
}

/** Where a Sentinel chat is shown: a sentinel's own on that sentinel, any other beside the pod. */
export function sentinelChatView(items: readonly Sentinel[], chat: string): { readonly kind: 'sentinel_page'; readonly id: string } | { readonly kind: 'sentinel_chat'; readonly chat: string } {
  const own = items.find((s) => botChatId(s.id) === chat);
  return own ? { kind: 'sentinel_page', id: own.id } : { kind: 'sentinel_chat', chat };
}

/** The question a sentinel waits for an answer to. */
export const askOf = (state: Pick<SentinelState, 'chats'>, sentinelId: string): BotAsk | undefined => state.chats?.chats.find((c) => c.sentinelId === sentinelId)?.ask;

// ---------------------------------------------------------------- how it is now

/** A run that went fine shows on its face this long. */
const PROUD_MS = 10 * 60_000;

/** `busy`: its agent answers in its chat right now. Thinking is work too. */
export function moodOf(state: Pick<SentinelState, 'runs' | 'chats' | 'troubles' | 'thinking'>, s: Sentinel, now: number, busy = false): Mood {
  const last = lastRunOf(state as SentinelState, s.id);
  if (last?.state === 'needs-you' || askOf(state, s.id)) return 'asking';
  if (busy || state.thinking?.[s.id] || (last && isLive(last.state))) return 'working';
  if (s.paused) return s.pausedWhy ? 'sorry' : 'asleep';
  if (last?.state === 'failed' || state.troubles?.[s.id]) return 'sorry';
  if (last?.state === 'done' && now - (last.endedAt ?? last.startedAt) < PROUD_MS) return 'happy';
  return 'idle';
}

/** One that was just made and has nothing to do yet. */
export const isNewborn = (s: Pick<Sentinel, 'steps'>): boolean => s.steps.length === 0;

/**
 * Whether a run's end is worth a message in its chat: what an agent wrote, what an event started,
 * and every failure. A script that keeps a number every five minutes says nothing: its tile does.
 */
export function worthSaying(s: Pick<Sentinel, 'steps' | 'trigger'>, run: Pick<RunSummary, 'state' | 'by'>): boolean {
  if (run.state === 'failed') return true;
  if (run.state !== 'done') return false;
  return run.by === 'you' || run.by === 'phone' || run.by === 'event' || s.steps.some((st) => st.kind === 'claude' || st.kind === 'friend');
}

// ---------------------------------------------------------------- how long it remembers

/** Days it keeps its runs and their files; 0: everything (up to the 200 runs any sentinel keeps). */
export const REMEMBER_DAYS = [7, 30, 90, 365, 0] as const;
/** The newest runs always stay, however old: there is something to look at. */
export const REMEMBER_AT_LEAST = 5;

export const rememberWords = (days: number | undefined): string => (!days ? 'Everything' : days === 365 ? 'A year' : days % 7 === 0 && days < 30 ? (days === 7 ? 'A week' : `${days / 7} weeks`) : `${days} days`);

/** What suits how often it runs: the more often, the sooner an old run says nothing new. */
export function autoRemember(t: Trigger): number {
  if (t.kind === 'schedule' && t.every === 'minutes') return 7;
  if (t.kind === 'schedule' && t.every === 'hours') return 30;
  if (t.kind === 'schedule' && t.every === 'cron') return ((n) => (n >= 24 ? 7 : n >= 2 ? 30 : 90))(cronDaily(t.cron));
  return 90;
}

/** The runs a sentinel has forgotten: past its days, not going, not among its newest, not its last good one. */
export function forgottenRuns(items: readonly Pick<Sentinel, 'id' | 'remember'>[], runs: readonly Pick<RunSummary, 'id' | 'sentinelId' | 'state' | 'startedAt' | 'endedAt'>[], now: number): string[] {
  return items.flatMap((s) => {
    if (!s.remember) return [];
    const before = now - s.remember * 86_400_000;
    const mine = runs.filter((r) => r.sentinelId === s.id).reverse();
    const lastGood = mine.find((r) => r.state === 'done')?.id;
    return mine.slice(REMEMBER_AT_LEAST).flatMap((r) => (!isLive(r.state) && r.id !== lastGood && (r.endedAt ?? r.startedAt) < before ? [r.id] : []));
  });
}
